// review-pr's stack summary (src/reviewSummary.ts): its start, as a pass, a gather and ui
// ask for it, and summarize, where the test is the review desk: it takes the request and
// answers. setsid logs what it would start, hc and the Herdr app are stand-ins, and no
// case may call Pi, gh, gt, origin or tuicr.
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext } from "vite-plus/test";
import { summaryInput } from "../src/reviewSummary.ts";
import { native } from "./parity_harness.ts";
import { blob, end, pr, reply, sha, summary } from "./review_pr_fixture.ts";
import { isolate, json, ROOT, writeJson } from "./shell.ts";

const setup = (ctx: TestContext) => {
  const shell = isolate();
  const { dir, stub, run, needCompiled } = shell;
  needCompiled(ctx);
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  for (const cli of ["hc", "herdr-app", "gh", "origin", "gt", "pi", "tuicr"])
    stub(cli, `echo "${cli} $*" >>"${dir}/calls"; exit 1`);
  onTestFinished(() => expect(read(join(dir, "calls"))).toBe(""));
  const stack = join(dir, "stack 7");
  const card = join(stack, "pr-7", sha);
  mkdirSync(card, { recursive: true });
  writeJson(join(stack, "stack.json"), { owner: "acme", repo: "widgets", root: 7, current: 7, prs: [pr] });
  writeJson(join(card, "run.json"), { status: "ready" });
  writeJson(join(card, "review.json"), reply);
  stub(
    "setsid",
    `[ -z "$BERCAIL_ROOT" ] || echo "BERCAIL_ROOT is set"; echo "$*" >>"${dir}/spawned"; echo err >&2; cat`,
  );
  const script = `set -euo pipefail; source "$ROOT/lib/common.sh"; source "$ROOT/lib/review.sh"; BERCAIL_SELF="\${SELF:-/x/a bercail}"
    R_STACK="$1"; _review_spawn_summary; echo went on`;
  return {
    ...shell,
    stack,
    card,
    read,
    argv: ["bash", "-c", script, "review", stack],
    spawn: (env = {}) => run(["bash", "-c", script, "review", stack], { input: "typed", env }),
    spawned: () => read(join(dir, "spawned")),
    asked: `-f /x/a bercail review-pr summarize --stack ${stack}\n`,
  };
};
// The review space with the desk t9, whose Pi is this process, and review-pr summarize.
const atDesk = ({ dir, home, stub, run, start, stack, read }: ReturnType<typeof setup>) => {
  const [wt, profile, inbox] = [join(dir, "wt"), join(home, ".local/share/bercail/pi"), join(stack, "desk/inbox")];
  for (const path of [wt, profile, inbox]) mkdirSync(path, { recursive: true });
  writeJson(join(stack, "stack.json"), { ...json(join(stack, "stack.json")), worktree: wt });
  writeJson(join(profile, "review.json"), ["pi", "--model", "openai/sol:high"]);
  writeFileSync(join(profile, "models"), "claude=x\n");
  writeJson(join(stack, "desk.json"), { session_id: "sid" });
  writeJson(join(stack, "desk/pi.json"), { pid: process.pid, session: "sid", model: "openai/sol", pin: null });
  writeJson(join(dir, "spaces.json"), { spaces: [{ id: "s1", folder: wt, tabs: [] }] });
  writeJson(join(dir, "facts.json"), { status: { state: "idle" }, labels: { "bercail.review.session": "sid" } });
  stub("herdr-app", `[ ! -e "${dir}/down" ] || exit 1; [ "$1" != ls ] || cat "${dir}/spaces.json"`);
  const desks = `echo '{"terminals":[{"address":"t9","state":"live"}]}'`;
  stub("hc", `case "$1" in ls) ${desks} ;; get) cat "${dir}/facts.json" ;; *) echo "hc $*" >>"${dir}/calls" ;; esac`);
  const argv = ["bash", `${ROOT}/bin/bercail`, "review-pr", "summarize", "--stack", stack];
  const asked = async () => {
    const requests = () => readdirSync(inbox).filter((name) => name.endsWith(".json"));
    for (let i = 0; i < 400 && !requests().length; i++) await sleep(25);
    return join(inbox, requests()[0]!);
  };
  const locks = () => readdirSync(stack).filter((name) => name.includes("lock"));
  // One run whose request the desk answers with TEXT, after BEFORE.
  const answered = async (text: string, before = () => {}) => {
    const child = start(argv);
    const said: Buffer[] = [];
    child.stdout!.on("data", (data: Buffer) => said.push(data));
    const file = await asked();
    const request = json(file);
    rmSync(file);
    const held = locks().sort();
    before();
    writeFileSync(request.out, `${end(text)}\n{"type":"agent_settled","aborted":false}\n`);
    const [status] = await once(child, "close");
    return { status, output: String(Buffer.concat(said)), request, held };
  };
  // The last summary's status, or "" for none.
  const saved = () => read(join(stack, "stack-summary.json")) && json(join(stack, "stack-summary.json"));
  return { inbox, asked, locks, answered, saved, argv, summarize: () => run(argv), start: () => start(argv) };
};
const again = (stack: string) => `-f ${ROOT}/bin/bercail review-pr summarize --stack ${stack}\n`;
const good = JSON.stringify(summary);
const wentOn = { status: 0, output: "went on\n" };

it("starts a summary off the terminal, its output in summary.log, when every card is ready and none has these cards", async (ctx) => {
  const { spawn, spawned, asked, stack, card, read } = setup(ctx);
  expect([spawn(), spawned(), read(join(stack, "summary.log"))]).toEqual([wentOn, asked, "err\n"]);
  const fingerprint = blob(String(await native(summaryInput(stack))));
  const save = (value: object) => writeJson(join(stack, "stack-summary.json"), { ...summary, fingerprint, ...value });
  save({ status: "ready" });
  expect([spawn(), spawned()]).toEqual([wentOn, asked]);
  // One that failed, or is for other cards, does not count.
  save({ status: "failed" });
  expect([spawn(), spawned()]).toEqual([wentOn, asked.repeat(2)]);
  save({ status: "ready" });
  writeJson(join(card, "review.json"), { ...reply, why: "Another reason" });
  expect([spawn(), spawned()]).toEqual([wentOn, asked.repeat(3)]);
});

it("starts none while a card is not ready or the stack cannot be read", (ctx) => {
  const { spawn, spawned, stack, card } = setup(ctx);
  writeJson(join(card, "run.json"), { status: "blocked" });
  expect(spawn()).toEqual(wentOn);
  writeFileSync(join(stack, "stack.json"), "{");
  expect([spawn(), spawned(), existsSync(join(stack, "summary.log"))]).toEqual([wentOn, "", false]);
});

it("starts one without setsid, and when git cannot say whether the last is for these cards", async (ctx) => {
  const { dir, run, stub, spawn, spawned, asked, stack } = setup(ctx);
  stub("git", "exit 128");
  expect([spawn(), spawned()]).toEqual([wentOn, asked]);
  const only = join(dir, "only");
  const tools = "bash sh jq git node env cat dirname basename sleep nohup readlink";
  run(["bash", "-c", `. "${ROOT}/tests/tool_path.sh" && PATH="${process.env.PATH}" tool_path "${only}" ${tools}`]);
  const self = join(dir, "bercail");
  writeFileSync(self, `#!/bin/sh\nsleep 0.3; echo "$*"; readlink /proc/self/fd/0\n`, { mode: 0o755 });
  expect(spawn({ PATH: only, SELF: self })).toEqual(wentOn);
  const log = () => readFileSync(join(stack, "summary.log"), "utf8");
  for (let i = 0; i < 200 && !log().includes("null"); i++) await sleep(25);
  expect(log()).toBe(`review-pr summarize --stack ${stack}\n/dev/null\n`);
});

it("a start that fails stops the caller", (ctx) => {
  const { stub, spawn } = setup(ctx);
  stub("setsid", "exit 7");
  expect(spawn()).toEqual({ status: 1, output: "" });
});

it("a Ctrl-C does not reach the check of a pass in the background", async (ctx) => {
  const { dir, start, stub, argv, spawned, asked } = setup(ctx);
  stub("git", `: >"${dir}/hashing"; sleep 0.7; echo x`);
  const caller = start(["bash", "-c", '"$@" & trap : INT; wait || wait', "caller", ...argv]);
  for (let i = 0; i < 400 && !existsSync(join(dir, "hashing")); i++) await sleep(25);
  const ended = once(caller, "exit");
  process.kill(-caller.pid!, "SIGINT");
  expect([await ended, spawned()]).toEqual([[0, null], asked]);
});

it("asks the desk once for a summary of these exact cards, and keeps it until one changes", async (ctx) => {
  const shell = setup(ctx);
  const { dir, stub, stack, card, read, spawned } = shell;
  const { answered, summarize, inbox, locks, saved } = atDesk(shell);
  // A pass has the desk, and lets go a while after summarize looked it up, just before it waits.
  symlinkSync(String(process.pid), join(stack, "desk-pass.lock"));
  const gets = `cat "${dir}/facts.json"; (sleep 1.5; rm -f "${stack}/desk-pass.lock") >/dev/null 2>&1 &`;
  const looks = `ls) echo '{"terminals":[{"address":"t9","state":"live"}]}' ;; get) ${gets} ;;`;
  stub("hc", `case "$1" in ${looks} *) echo "hc $*" >>"${dir}/calls" ;; esac`);
  const { status, output, request, held } = await answered(good);
  expect([status, output, held]).toEqual([0, "", ["desk-pass.lock", "summary.lock"]]);
  expect(request.prompt).toMatch(/^Stack summary mode\. Read summary-input\.json\./);
  const input = read(join(stack, "summary-input.json"));
  expect(JSON.parse(input)).toMatchObject({ repo: "acme/widgets", prs: [{ review: reply }] });
  expect(saved()).toEqual({ ...summary, status: "ready", fingerprint: blob(input), session_id: "sid" });
  expect(summarize()).toEqual({ status: 0, output: "" });
  writeJson(join(card, "review.json"), { ...reply, why: "Another reason" });
  expect((await answered("no JSON")).status).toBe(1);
  const reason = "the desk did not return a valid stack summary; see summary.err and summary.log";
  expect(saved()).toMatchObject({ status: "failed", reason });
  // A failed one is asked for again.
  expect((await answered(good)).status).toBe(0);
  expect([saved().status, locks(), readdirSync(inbox), spawned()]).toEqual(["ready", [], [], ""]);
});

it("starts another when a card changed under the turn, and keeps neither a lock nor the stale summary", async (ctx) => {
  const shell = setup(ctx);
  const { dir, stack, card, stub, spawned, read } = shell;
  const { answered, locks, saved } = atDesk(shell);
  const change = () => writeJson(join(card, "review.json"), { ...reply, why: "Another reason" });
  // The other would find a lock still held, and leave.
  stub("setsid", `ls "${stack}" | grep lock; echo "$*" >>"${dir}/spawned"`);
  const { status, output } = await answered(good, change);
  expect([status, output, spawned(), locks(), saved()]).toEqual([0, "", again(stack), [], ""]);
  expect(read(join(stack, "summary.log"))).toBe("");
  // Nor one that git cannot say is for these cards.
  expect((await answered(good, () => stub("git", "exit 128"))).status).toBe(0);
  rmSync(join(dir, "bin/git"));
  expect([spawned(), saved()]).toEqual([again(stack).repeat(2), ""]);
  // Gone, not changed: nothing to summarize now.
  expect((await answered(good, () => rmSync(join(card, "review.json")))).status).toBe(0);
  expect([spawned(), saved()]).toEqual([again(stack).repeat(2), ""]);
});

it("does nothing beside another summarizer or without every card, and says why the desk cannot", (ctx) => {
  const shell = setup(ctx);
  const { dir, stack, card, spawned } = shell;
  const { summarize, inbox, locks } = atDesk(shell);
  const nothing = { status: 0, output: "" };
  symlinkSync(String(process.pid), join(stack, "summary.lock"));
  expect([summarize(), locks(), spawned()]).toEqual([nothing, ["summary.lock"], ""]);
  rmSync(join(stack, "summary.lock"));
  writeJson(join(card, "run.json"), { status: "blocked" });
  expect(summarize()).toEqual(nothing);
  writeJson(join(card, "run.json"), { status: "ready" });
  writeJson(join(dir, "facts.json"), { status: { state: "working" }, labels: {} });
  const working = "error: review desk t9 is working; let it finish before opening the review session\n";
  expect(summarize()).toEqual({ status: 1, output: working });
  writeFileSync(join(dir, "down"), "");
  const down = "error: the stack summary needs the review desk in the Herdr app\n";
  expect(summarize()).toEqual({ status: 1, output: down });
  expect([readdirSync(inbox), locks(), existsSync(join(stack, "summary-input.json"))]).toEqual([[], [], false]);
});

it("names a file it cannot write, and says nothing of an hc that a Ctrl-C ended first; both free the locks", async (ctx) => {
  const shell = setup(ctx);
  const { stack, stub } = shell;
  const { answered, summarize, locks } = atDesk(shell);
  const { status, output } = await answered(good, () => mkdirSync(join(stack, "stack-summary.json")));
  expect([status, output, locks()]).toEqual([1, `error: cannot write ${stack}/stack-summary.json\n`, []]);
  stub("hc", `[ "$1" = get ] && kill -INT $$; echo '{"terminals":[{"address":"t9","state":"live"}]}'`);
  expect([summarize(), locks()]).toEqual([{ status: 130, output: "" }, []]);
});

it("a desk that quits fails the summary, and summary.err says so", async (ctx) => {
  const shell = setup(ctx);
  const { stack, read } = shell;
  const { start, asked, locks, saved } = atDesk(shell);
  const child = start();
  await asked();
  // An answer the desk did not finish does not count.
  writeFileSync(join(stack, "summary.jsonl"), `${end(good)}\n`);
  rmSync(join(stack, "desk/pi.json"));
  expect(await once(child, "exit")).toEqual([1, null]);
  expect(read(join(stack, "summary.err"))).toBe("the review desk exited before the turn finished\n");
  expect([saved().status, locks()]).toEqual(["failed", []]);
});

for (const [signal, status] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const) {
  it(`a ${signal} to summarize alone ends its turn too, and frees both locks`, async (ctx) => {
    const shell = setup(ctx);
    const { stack } = shell;
    const { start, asked, inbox, locks } = atDesk(shell);
    for (const taken of [false, true]) {
      const child = start();
      const file = await asked();
      if (taken) renameSync(file, join(stack, "taken"));
      const ended = once(child, "exit");
      child.kill(signal);
      expect(await ended).toEqual([status, null]);
      // review.ts ends the turn it took when it sees the cancel file.
      expect([readdirSync(inbox), locks(), existsSync(join(stack, "summary.jsonl.cancel"))]).toEqual([[], [], taken]);
    }
  });
}

it("ui shows the stack, then has the desk ready and starts the summary it needs", (ctx) => {
  const shell = setup(ctx);
  const { dir, home, run, stack, spawned } = shell;
  const { argv } = atDesk(shell);
  mkdirSync(join(home, ".config/herdr-app/mods/bercail-review"), { recursive: true });
  writeFileSync(join(home, ".config/herdr-app/mods/bercail-review/main.js"), "");
  writeJson(join(dir, "spaces.json"), {
    spaces: [{ id: "s1", folder: join(dir, "wt"), tabs: [{ id: "tb1", name: "Stack" }] }],
  });
  const ui = argv.map((word) => (word === "summarize" ? "ui" : word));
  expect([run(ui), spawned()]).toEqual([{ status: 0, output: "" }, again(stack)]);
});

for (const [signal, status] of [
  ["SIGTERM", 143],
  ["SIGHUP", 129],
] as const) {
  it(`a ${signal} to a summarize in the background of a script ends its turn too`, async (ctx) => {
    const shell = setup(ctx);
    const { dir, read } = shell;
    const { argv, asked, inbox, locks } = atDesk(shell);
    const script = `"$@" & echo $! >"${dir}/job"; wait $!; echo $? >"${dir}/status"`;
    const caller = shell.start(["bash", "-c", script, "caller", ...argv]);
    await asked();
    process.kill(Number(read(join(dir, "job"))), signal);
    await once(caller, "exit");
    expect([read(join(dir, "status")), readdirSync(inbox), locks()]).toEqual([`${status}\n`, [], []]);
  });
}

it("a Ctrl-C does not reach a summarize in the background of a script", async (ctx) => {
  const shell = setup(ctx);
  const { stack } = shell;
  const { argv, asked, saved } = atDesk(shell);
  const caller = shell.start(["bash", "-c", '"$@" & trap : INT; wait || wait', "caller", ...argv]);
  const file = await asked();
  const ended = once(caller, "exit");
  process.kill(-caller.pid!, "SIGINT");
  await sleep(300);
  rmSync(file);
  writeFileSync(join(stack, "summary.jsonl"), `${end(good)}\n{"type":"agent_settled","aborted":false}\n`);
  expect([await ended, saved().status]).toEqual([[0, null], "ready"]);
});
