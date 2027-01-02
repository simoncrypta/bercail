// Home → scratch panel and recorder → isolated guard worker → logging fake Entire.
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { homeWindow } from "./home_window.ts";
import { isolateCli, json, ROOT } from "./shell.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

for (const [key, choice] of [
  ["1", "Allow"],
  ["2", "Deny"],
]) {
  it(`Home: ${key} then Enter records ${choice} for the waiting guard worker`, async (ctx) => {
    const { env, run, start, stub, needNode, log } = isolateCli(ctx);
    needNode();
    expect(run(["git", "init", "-q"])).toEqual({ status: 0, output: "" });
    env.BERCAIL_GUARD_ASK_POLL_MS = "100";
    stub("notify-send", "exit 0");
    stub(
      "entire",
      String.raw`
      if [ "$1" = agent-help ]; then echo '{}'; exit; fi
      printf '%s\0' "$@" >>"$LOG"`,
    );
    const bin = join(ROOT, "bin/bercail");
    const state = join(env.XDG_STATE_HOME!, "bercail/shep");
    function read(...argv: string[]) {
      const { status, output } = run(argv);
      expect(status, output).toBe(0);
      return JSON.parse(output);
    }
    const command = "entire trail update 41 --intent 'two words'";
    const { id } = read(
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
        console.log(JSON.stringify(writeTicket({ command, cwd, op, facts, shep, reason: "Update the trail?" })));`,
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
    const home = await homeWindow(() => question("panel").cards);
    expect((await home.step("n")).screen).toContain(command);
    const picked = await home.step(key);
    expect(picked.request).toBeUndefined();
    expect(picked.screen).toContain(`Answer ${choice}`);
    const { request } = await home.step("enter");
    expect(request).toEqual({ requestId: expect.any(String), token: "Q1@1", choice, source: "panel picker" });
    const reply = question("answer", JSON.stringify(request));
    expect(reply.accepted, reply.reason).toBe(true);
    expect((await home.step(reply)).ids).not.toContain("home-Q1@1");

    expect(await exited, output).toEqual([0, null]);
    const [q] = json(ledger).questions;
    expect(q.status).toBe("answered");
    expect(q.answer).toMatchObject({ choice, source: "panel picker", requestId: request.requestId });
    const allow = choice === "Allow";
    expect(q.guardClaim).toEqual(allow ? { at: expect.any(String) } : undefined);
    const event = json(join(state, `inbox/guard-${id}.json`));
    expect(event).toMatchObject(allow ? { outcome: "ran", exit: 0 } : { outcome: "denied" });
    const argv = ["trail", "update", "41", "--intent", "two words"];
    expect(readFileSync(log, "utf8")).toBe(allow ? argv.join("\0") + "\0" : "");
  });
}
