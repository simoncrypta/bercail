// The deployed web holder with real Pi as its reader: HOLDER is its file, and the pi on PATH writes
// its pid to $HOME/pids and takes its calls from $HOME/calls. A search for "hang" gets no reply.
// Usage: node tests/web_holder_live.ts HOLDER
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const home = process.env.HOME!;
const preload = join(home, "exa.mjs");
writeFileSync(
  preload,
  `globalThis.fetch = (_, { body }) => body.includes("hang") ? new Promise(() => {})
    : Promise.resolve(Response.json({ id: 1, result: { content: [{ type: "text", text: "found by the holder" }] } }));`,
);
const holder = spawn(process.execPath, ["--import", preload, process.argv[2]!], {
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => holder.kill("SIGKILL"));
await once(holder.stdout!, "data");

function ask(calls: unknown[]) {
  writeFileSync(join(home, "calls"), JSON.stringify(calls));
  const asker = connect(join(process.env.XDG_STATE_HOME!, "bercail/web/holder.sock"));
  let got = "";
  asker.on("data", (chunk) => (got += chunk)).on("error", () => {});
  asker.write(`${JSON.stringify({ op: "ask", question: "What is it?", role: "builder" })}\n`);
  return once(asker, "close").then(() => got);
}
const pids = () => readFileSync(join(home, "pids"), "utf8").trim().split("\n").map(Number);
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
async function until(what: string, check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await sleep(100);
  }
  assert.fail(`timed out: ${what}`);
}

const answer = { tool: "answer", input: { answer: "Zero.", quotes: [], unsure: "nothing" } };
const got = await ask([{ query: "limits" }, answer]);
assert.match(got, /Read by fake-guard\/model: 0 pages/, got);
assert.match(got, /not checked:\\n\\nZero\./);
await until("the answered reader ends", () => !alive(pids()[0]!));

const lost = ask([{ query: "hang" }]);
await until("a second reader starts", () => pids().length === 2);
// Long enough for Pi to reach its search, where it waits on the holder.
await sleep(4000);
assert.ok(alive(pids()[1]!), "the reader waits on its search");
// Stopped, it can no more end itself than one in a busy loop.
process.kill(pids()[1]!, "SIGSTOP");
holder.kill("SIGKILL");
assert.equal(await lost, "", "a killed holder replies nothing");
await until("the stopped reader ends with its holder", () => !alive(pids()[1]!));
console.log("PASS");
