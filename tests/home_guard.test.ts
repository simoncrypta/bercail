// Home → scratch panel and recorder → isolated guard worker → logging fake Entire or cleanup.
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, type TestContext, vi } from "vite-plus/test";
import { homeWindow } from "./home_window.ts";
import { isolateCli, json, ROOT } from "./shell.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Home guard", () => {
  type Answer = { choice: string; requestId: string; source: string };
  async function open(ctx: TestContext, mode = "wait") {
    const { dir, env, run, start, stub, needNode, log } = isolateCli(ctx);
    needNode();
    expect(run(["git", "init", "-q"])).toEqual({ status: 0, output: "" });
    const local = mode === "cleanup" || mode === "due";
    const wt = join(dir, "worktree");
    if (local) {
      const git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com"];
      expect(run([...git, "commit", "-qm", "base", "--allow-empty"]).status).toBe(0);
      expect(run(["git", "worktree", "add", "-q", wt]).status).toBe(0);
    }
    env.BERCAIL_GUARD_ASK_POLL_MS = "100";
    env.BERCAIL_BIN = join(dir, "bin/bercail");
    env.MODE = mode;
    stub("notify-send", "exit 0");
    stub("hc", `echo '{"error":{"kind":"not_found"}}' >&2; exit 3`);
    // Hold the check or default until the competing answer lands. At loss points
    // exec makes the worker our parent, so even the detached fake exits with it.
    stub(
      "gate",
      `exec node -e '
      const { existsSync, writeFileSync, renameSync } = require("node:fs");
      const parent = process.ppid, file = process.env.LOG + ".gate";
      writeFileSync(file + ".new", String(parent));
      renameSync(file + ".new", file);
      setTimeout(() => process.exit(1), 30000).unref();
      const timer = setInterval(() => {
        if (process.ppid !== parent || existsSync(file + ".resume")) {
          clearInterval(timer);
          writeFileSync(file + ".done", "");
        }
      }, 20);'`,
    );
    stub(
      "bercail",
      String.raw`
      if [ "$1" = cleanup ]; then printf '%s\0' "$@" >>"$LOG"; exit; fi
      case "$*" in
        'guard check') gate || exit 1 ;;
        'shep question get '*) printf . >>"$LOG.polls" ;;
        'shep question guard-default '*) if [ "$MODE" = due ]; then gate || exit 1; fi ;;
        'shep question guard-claim '*)
          if [ "$MODE" = before ]; then exec gate; fi
          if [ "$MODE" = claimed ]; then "$ROOT/bin/bercail" "$@" && exec gate; exit 1; fi ;;
      esac
      exec "$ROOT/bin/bercail" "$@"`,
    );
    stub(
      "entire",
      String.raw`
      if [ "$1" = agent-help ]; then echo '{}'; exit; fi
      printf '%s\0' "$@" >>"$LOG"
      if [ "$MODE" = ran ]; then exec gate; fi`,
    );
    const bin = join(ROOT, "bin/bercail");
    const state = join(env.XDG_STATE_HOME!, "bercail/shep");
    function read(...argv: string[]) {
      const { status, output } = run(argv);
      expect(status, output).toBe(0);
      return JSON.parse(output);
    }
    const clock = join(dir, "clock");
    writeFileSync(clock, "0");
    writeFileSync(
      `${clock}.mjs`,
      `import { readFileSync } from "node:fs";
      const Real = Date;
      globalThis.Date = class extends Real {
        constructor(...args) { super(...(args.length ? args : [Date.now()])); }
        static now() { return Real.now() + Number(readFileSync(process.env.CLOCK)); }
      };`,
    );
    env.CLOCK = clock;
    env.NODE_OPTIONS = `--import=${clock}.mjs`;
    const command = local ? `bercail cleanup ${wt}` : "entire trail update 41 --intent 'two words'";
    const { id, expires } = read(
      "node",
      "--input-type=module",
      "-e",
      `
        const [guard, command] = process.argv.slice(1);
        const { guardOperation, pinOperation, writeTicket } = await import(guard);
        const cwd = process.cwd();
        const op = guardOperation(command, cwd, process.env.HOME);
        if (typeof op === "string") throw Error(op);
        const facts = await pinOperation(op);
        const shep = { terminal: "shep", session: "s1" };
        console.log(JSON.stringify(writeTicket({ command, cwd, op, facts, shep, reason: "Allow this command?" })));`,
      join(ROOT, "bstack/pi/extensions/guard.ts"),
      command,
    );
    // start kills the worker group on test finish, including a failed assertion before Enter.
    const worker = start([bin, "guard", "ask", id]);
    const exited = once(worker, "exit");
    let output = "";
    worker.stdout.on("data", (data) => (output += data));
    const ledger = join(state, "questions.json");
    await vi.waitUntil(() => existsSync(ledger) || worker.exitCode !== null, 30_000);
    expect(worker.exitCode, output).toBeNull();
    expect(json(ledger).questions[0].guard.ticket).toBe(id);

    vi.useFakeTimers({ toFake: ["Date"] });
    const question = (...args: string[]) => read(bin, "shep", "question", ...args);
    const cards = () => question("panel").cards;
    const home = await homeWindow(cards);
    expect((await home.step("n")).screen).toContain(command);
    const current = () => json(ledger).questions[0];
    const event = join(state, `inbox/guard-${id}.json`);
    const argv = local ? ["cleanup", wt] : ["trail", "update", "41", "--intent", "two words"];
    const effect = (ran: boolean) => expect(readFileSync(log, "utf8")).toBe(ran ? argv.join("\0") + "\0" : "");
    const answer = (request: Answer) => question("answer", JSON.stringify(request));
    const blocked = () => vi.waitUntil(() => existsSync(`${log}.gate`), 30_000);
    const release = () => writeFileSync(`${log}.gate.resume`, "");
    // Only this recorder uses the gated guard check. Both read the same pending revision.
    async function overtake(slow: Answer, fast: Answer) {
      const vars = [`BERCAIL_SHEP_STATE=${state}`, `BERCAIL_SHEP_BIN=${env.BERCAIL_BIN}`];
      const cli = join(ROOT, "shep/pi/question-cli.ts");
      const child = start(["env", ...vars, "node", cli, "answer", JSON.stringify(slow)]);
      const closed = once(child, "close");
      let out = "";
      child.stdout.on("data", (data) => (out += data));
      await blocked();
      expect(current().status).toBe("pending");
      const won = answer(fast);
      expect(child.exitCode).toBeNull();
      release();
      expect(await closed, out).toEqual([0, null]);
      expect(existsSync(`${log}.gate.done`)).toBe(true);
      return [won, JSON.parse(out)];
    }
    async function pick(choice: string) {
      const picked = await home.step(choice === "Allow" ? "1" : "2");
      expect(picked.request).toBeUndefined();
      expect(picked.screen).toContain(`Answer ${choice}`);
    }
    async function send(choice: string) {
      await pick(choice);
      const { request } = await home.step("enter");
      expect(request).toEqual({ requestId: expect.any(String), token: "Q1@1", choice, source: "panel picker" });
      return request;
    }
    async function gone(input: Parameters<typeof home.step>[0]) {
      const frame = await home.step(input);
      expect(frame.ids).not.toContain("home-Q1@1");
      return frame.screen;
    }
    async function finish({ choice, source, requestId }: Answer) {
      expect(await exited, output).toEqual([0, null]);
      const q = current();
      expect(q.status).toBe("answered");
      expect(q.answer).toMatchObject({ choice, source, requestId });
      const allow = choice === "Allow";
      expect(q.guardClaim).toEqual(allow ? { at: expect.any(String) } : undefined);
      expect(json(event)).toMatchObject(allow ? { outcome: "ran", exit: 0 } : { outcome: "denied" });
      effect(allow);
    }
    async function submit(request: Answer) {
      const reply = answer(request);
      expect(reply.accepted, reply.reason).toBe(true);
      if (mode === "due") release();
      await gone(reply);
      await finish(request);
    }
    async function advance(minutes: number, until: "pending" | "default" = "pending") {
      const time = Date.parse(expires) + minutes * 60_000;
      vi.setSystemTime(time);
      writeFileSync(`${clock}.new`, String(time - vi.getRealSystemTime()));
      renameSync(`${clock}.new`, clock);
      if (until === "default") return;
      // A second get means the worker processed at least one poll on the new clock.
      const polls = () => (existsSync(`${log}.polls`) ? readFileSync(`${log}.polls`).length : 0);
      const target = polls() + 2;
      await vi.waitUntil(() => polls() >= target, 30_000);
      expect(current().status).toBe("pending");
      effect(false);
    }
    async function lose() {
      await blocked();
      expect(json(`${log}.gate`)).toBe(worker.pid);
      worker.kill("SIGKILL");
      expect(await exited).toEqual([null, "SIGKILL"]);
      await vi.waitUntil(() => existsSync(`${log}.gate.done`), 30_000);
      return question("expire");
    }
    async function move() {
      expect(run(["git", "-C", wt, "switch", "-qc", "moved"]).status).toBe(0);
      expect(await exited, output).toEqual([0, null]);
    }
    const workerChecks = { finish, current, effect, event, advance, blocked, lose, move };
    return { home, cards, pick, send, answer, overtake, submit, gone, ...workerChecks };
  }

  for (const choice of ["Allow", "Deny"]) {
    it(`Home records ${choice} for the waiting guard worker`, async (ctx) => {
      const { submit, send } = await open(ctx);
      await submit(await send(choice));
    });
  }

  for (const [winner, choice] of [
    ["Home", "Deny"],
    ["Decisions", "Deny"],
    ["Decisions", "Allow"],
  ]) {
    it(`Home sends Allow and Decisions sends ${choice} before either records: ${winner} wins`, async (ctx) => {
      const { cards, send, answer, overtake, finish, gone } = await open(ctx);
      const other = await homeWindow(cards, "decisions");
      const a = await send("Allow");
      await other.step(choice === "Allow" ? "1" : "2");
      const { request: b } = await other.step("enter");
      expect(b).toEqual({ requestId: expect.any(String), token: "Q1@1", choice, source: "panel picker" });
      expect(a.requestId).not.toBe(b.requestId);
      const homeWins = winner === "Home";
      const [won, lost] = homeWins ? [answer(a), answer(b)] : await overtake(a, b);
      expect(won.accepted).toBe(true);
      expect(lost).toMatchObject({ accepted: false, reason: "question is answered" });
      await gone("draw"); // The poll sees it leave before the answer reply arrives.
      const screen = await gone(homeWins ? won : lost);
      if (homeWins) expect(screen).not.toContain("Not recorded");
      else expect(screen).toContain(`Not recorded: ${lost.reason}`);
      await other.step(homeWins ? lost : won);
      await finish(homeWins ? a : b);
    });
  }

  it("a watched local default wins while Home has only picked Deny", async (ctx) => {
    const { pick, advance, finish, gone, event } = await open(ctx, "cleanup");
    await advance(-1);
    await pick("Deny");
    await advance(1, "default");
    await finish({ choice: "Allow", source: "guard default at expiry", requestId: "default:Q1@1" });
    expect(json(event).defaulted).toBe(true);
    expect(await gone("draw")).not.toContain("Answer Deny");
  });

  it("Home Deny wins while the worker is about to record the default", async (ctx) => {
    const { advance, blocked, home, send, submit } = await open(ctx, "due");
    await advance(-1);
    await advance(1, "default");
    await blocked();
    expect((await home.step("draw")).screen).toContain("Due · checking default");
    await submit(await send("Deny"));
  });

  it("a manual wait past the hour still takes Home Allow", async (ctx) => {
    const { advance, home, send, submit } = await open(ctx);
    await advance(10);
    expect((await home.step("draw")).screen).toContain("Waiting for you · no deadline");
    await submit(await send("Allow"));
  });

  for (const sent of [false, true]) {
    it(`missing the watched hour with Home Allow ${sent ? "sent" : "picked"}`, async (ctx) => {
      const { pick, send, advance, home, current, submit } = await open(ctx, "cleanup");
      expect(current().guard.defaults).toBeDefined();
      await pick("Allow");
      const pending = sent && (await home.step("enter")).request;
      await advance(10);
      expect(current().guard.expires).toBeNull();
      const frame = await home.step("draw");
      expect(frame.screen).toContain("Waiting for you · no deadline");
      if (sent) expect(frame.request).toEqual(pending);
      else expect(frame.screen).not.toContain("Answer Allow");
      await submit(sent ? pending : await send("Deny"));
    });
  }

  it("a changed worktree withdraws a picked Home Allow before Enter", async (ctx) => {
    const { home, pick, move, answer, current, effect, event, gone } = await open(ctx, "cleanup");
    await pick("Allow");
    await move();
    const { request } = await home.step("enter"); // The frame still shows the old branch.
    expect(request.choice).toBe("Allow");
    const reply = answer(request);
    expect(reply).toMatchObject({ accepted: false, reason: "question is withdrawn" });
    expect(current().status).toBe("withdrawn");
    expect(current().guardClaim).toBeUndefined();
    expect(json(event)).toMatchObject({ outcome: "changed", why: expect.stringContaining("branch") });
    expect(await gone(reply)).toContain(`Not recorded: ${reply.reason}`);
    effect(false);
  });

  for (const mode of ["before", "claimed", "ran"]) {
    it(`Home Allow with worker lost (${mode})`, async (ctx) => {
      const { send, answer, lose, current, event, effect, gone } = await open(ctx, mode);
      const request = await send("Allow");
      const reply = answer(request);
      expect(reply.accepted).toBe(true);
      const before = mode === "before";
      expect(await lose()).toEqual(before ? ["Q1@1 lost", "Q1@1 told"] : []);
      const q = current();
      expect(q.status).toBe("answered");
      expect(q.answer).toMatchObject({ requestId: request.requestId, choice: "Allow", source: "panel picker" });
      expect(q.guardClaim).toEqual(before ? undefined : { at: expect.any(String) });
      expect(q.guardLost).toEqual(before ? { at: expect.any(String), told: true } : undefined);
      if (before) expect(json(event).outcome).toBe("lost");
      else expect(existsSync(event)).toBe(false);
      // A recorded pick adds no run receipt. A lost reply stays uncertain even after a reload.
      if (mode === "ran") {
        expect(await gone("disconnect")).toContain("couldn't confirm");
        expect(await gone("draw")).toContain("couldn't confirm");
      } else {
        const refreshed = await gone("draw");
        expect(await gone(reply)).toBe(refreshed);
      }
      effect(mode === "ran");
    });
  }
});
