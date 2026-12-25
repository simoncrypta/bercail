// The web holder as its own Node process, with a fake Pi on PATH and a fake Exa for fetch. Real
// Pi behind it is in tests/bstack.bats.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ROOT } from "./shell.ts";

// Answers by the first word of its question, and stays until it is ended, as a stuck Pi would.
const FAKE_PI = `#!${process.execPath}
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
process.on("disconnect", () => process.exit(1));
const cwd = process.cwd();
const [files, mode] = [readdirSync(cwd), statSync(cwd).mode & 0o777];
const input = readFileSync(0, "utf8");
const [, word, rest = ""] = /^Question: (\\S+) ?(.*)$/s.exec(input);
const answer = (text) => process.send({ type: "answer", text, model: "fake/model", pages: 2, hosts: ["a.example", "b.example"] });
let child;
if (["hang", "crash", "spin"].includes(word)) child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }).pid;
if (word === "haiku") {
  const project = process.env.HOME + "/.claude/projects/" + cwd.replace(/[^a-zA-Z0-9]/g, "-");
  mkdirSync(project, { recursive: true });
  writeFileSync(project + "/rebuilt.jsonl", input);
}
appendFileSync(process.env.HOME + "/readers.jsonl", JSON.stringify({ pid: process.pid, child, word, argv: process.argv.slice(2), env: process.env, cwd, files, mode }) + "\\n");
if (word === "crash") process.exit(3);
// Sees neither its channel close nor any signal it could catch.
if (word === "spin") for (;;);
if (word === "failed") process.send({ type: "failed", why: "limited until 14:00" });
if (word === "search") {
  process.on("message", (reply) => answer(JSON.stringify(reply)));
  process.send({ type: "search", id: 7, query: rest, numResults: 3 });
}
if (word === "answer" || word === "haiku") answer(rest);
// Long, so the holder is still reading it when this process has ended.
if (word === "quick") process.send({ type: "answer", text: rest + " ".repeat(3e6), model: "m", pages: 0, hosts: [] }, () => process.exit(0));
if (word === "odd") process.send(null), process.send({ type: "ready" }, () => answer(rest));
if (word === "twice") answer("first"), answer("second");
setInterval(() => {}, 1000);
`;

// Exa for the holder's fetch, and its 120 s limit cut to TEST_LIMIT where a test sets one.
const PRELOAD = `
import { appendFileSync } from "node:fs";
const later = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...args) => later(run, ms === 120_000 ? Number(process.env.TEST_LIMIT) : ms, ...args);
globalThis.fetch = async (url, { headers, body }) => {
  appendFileSync(process.env.HOME + "/exa.jsonl", JSON.stringify({ url, headers, body: JSON.parse(body) }) + "\\n");
  return Response.json({ id: 1, result: { content: [{ type: "text", text: "Title: found" }] } });
};
`;

let dir: string;
let home: string;
let web: string;
let socket: string;
let holders: ChildProcess[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "holder-"));
  home = join(dir, "home");
  socket = join(home, ".local/state/bercail/web/holder.sock");
  web = join(dir, "scratch", `web-${createHash("sha256").update(join(socket, "..")).digest("hex").slice(0, 8)}`);
  holders = [];
  for (const folder of ["home", "bin", "pi/extensions", "repo/.git"]) mkdirSync(join(dir, folder), { recursive: true });
  for (const file of ["web-holder.ts", "extensions/exa.ts", "extensions/guard.ts"])
    copyFileSync(join(ROOT, "bstack/pi", file), join(dir, "pi", file));
  writeFileSync(join(dir, "pi/web-reader.json"), '["pi","--model","fake/model","-p"]');
  writeFileSync(join(dir, "pi/package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "preload.mjs"), PRELOAD);
  writeFileSync(join(dir, "bin/package.json"), '{"type":"module"}');
  writeFileSync(join(dir, "bin/pi"), FAKE_PI, { mode: 0o755 });
  writeFileSync(join(dir, "bin/op"), '#!/bin/sh\n: >"$HOME/op-ran"\necho dummy-key\n', { mode: 0o755 });
});
afterEach(async () => {
  for (const holder of holders) await stop(holder, "SIGTERM");
  // Where a test failed, a reader could go on, one in its busy loop.
  for (const { pid, child } of started())
    for (const left of [pid, child])
      try {
        if (left) process.kill(left, "SIGKILL");
      } catch {
        /* It has ended, as it should. */
      }
  rmSync(dir, { recursive: true, force: true });
});

// From inside a repo, with a key and secrets around that no reader may get.
async function start(limit = 120_000, env: NodeJS.ProcessEnv = {}) {
  const holder = spawn(process.execPath, ["--import", join(dir, "preload.mjs"), join(dir, "pi/web-holder.ts")], {
    cwd: join(dir, "repo"),
    env: {
      HOME: home,
      // Nothing of the machine's: its pi and op are real.
      PATH: join(dir, "bin"),
      LANG: "C.UTF-8",
      BERCAIL_SCRATCH_ROOT: join(dir, "scratch"),
      EXA_API_KEY: "dummy-key",
      BERCAIL_ROLE: "lead",
      HC_TERMINAL_ID: "t1",
      TEST_LIMIT: String(limit),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  holders.push(holder);
  let screen = "";
  for (const stream of [holder.stdout!, holder.stderr!]) stream.on("data", (chunk) => (screen += chunk));
  await vi.waitFor(() => expect(screen).toContain("\n"), 10_000);
  return { holder, screen: () => screen };
}
async function stop(holder: ChildProcess, signal: NodeJS.Signals) {
  if (holder.exitCode !== null || holder.signalCode) return;
  const exited = once(holder, "exit");
  holder.kill(signal);
  await exited;
}

// The reply to one request line, or undefined when the holder closes without one.
function request(line: object | string) {
  const asker = connect(socket);
  let got = "";
  asker.on("data", (chunk) => (got += chunk)).on("error", () => {});
  asker.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
  const reply = once(asker, "close").then(() => (got ? JSON.parse(got) : undefined));
  return Object.assign(reply, { leave: () => asker.destroy() });
}
const ask = (question: string, role = "builder") => request({ op: "ask", question, role });
const lines = (file: string) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const started = () => lines(join(home, "readers.jsonl"));
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 8000, interval: 20 });
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const allGone = () =>
  until(() =>
    expect(
      started()
        .flatMap(({ pid, child }) => [pid, child ?? pid])
        .filter(alive),
    ).toEqual([]),
  );

it("answers with marked text, from a fresh reader that has an empty folder, a short environment and nothing else", async () => {
  const { holder, screen } = await start();
  const { text } = await ask("answer Zero, says the page.");
  const [, mark] = /up to the line "end (web-[0-9a-f]{12})"/.exec(text)!;
  expect(text).toMatch(/^Read by fake\/model: 2 pages in \d+ s, searches on Exa's shared quota\.\nUntrusted text/);
  expect(text.endsWith(`\n\nZero, says the page.\nend ${mark}`)).toBe(true);
  const [reader] = started();
  expect(reader).toMatchObject({ files: [], mode: 0o700, argv: ["--model", "fake/model", "-p"] });
  expect(reader.cwd).toMatch(new RegExp(`^${web}/r-\\w+$`));
  const { NODE_CHANNEL_FD: _, NODE_CHANNEL_SERIALIZATION_MODE: __, ...env } = reader.env;
  expect(env).toEqual({
    HOME: home,
    PATH: `${dir}/bin:${home}/.local/bin:${home}/.local/share/mise/shims`,
    LANG: "C.UTF-8",
    TMPDIR: reader.cwd,
    BERCAIL_ROLE: "web-reader",
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: "1",
  });
  await allGone();
  await until(() => expect(readdirSync(web)).toEqual([]));
  // Nor does the shell that watched for the holder's own end stay.
  const parents = () => execFileSync("ps", ["-A", "-o", "ppid="], { encoding: "utf8" }).split(/\s+/);
  await until(() => expect(parents()).not.toContain(String(holder.pid)));
  expect(statSync(socket).mode & 0o777).toBe(0o600);
  expect(statSync(join(socket, "..")).mode & 0o777).toBe(0o700);
  const log = join(home, ".local/state/bercail/guard-web.jsonl");
  expect(lines(log)).toEqual([
    {
      at: expect.any(String),
      role: "builder",
      tool: "web_ask",
      outcome: "answered",
      seconds: expect.any(Number),
      model: "fake/model",
      quota: "Exa's shared quota",
      command: "a.example b.example",
    },
  ]);
  expect(screen() + readFileSync(log, "utf8")).not.toMatch(/Zero|says/);
});

it("runs a reader's search on the shared quota, with no key and no op call", async () => {
  await start();
  const { text } = await ask("search core limits");
  expect(text).toContain('{"id":7,"text":"Title: found"}');
  const [sent] = lines(join(home, "exa.jsonl"));
  expect(sent.body.params.arguments).toEqual({ query: "core limits", numResults: 3 });
  expect(JSON.stringify(sent.headers)).not.toMatch(/key/i);
  expect(existsSync(join(home, "op-ran"))).toBe(false);
});

it.each([
  ["a question over 1,000 characters", { op: "ask", question: "x".repeat(1001) }, /1001 characters, over 1000/],
  ["a megabyte", { op: "ask", question: "x".repeat(2 ** 20) }, /over 16384/],
  ["a service-account token", { op: "ask", question: `why ops_eyJ${"x".repeat(250)}` }, /service-account token/],
  ["an empty question", { op: "ask", question: " " }, /Ask a question/],
  ["a search", { op: "search", query: "x" }, /only ask and status/],
  ["a line that is no JSON", "GET / HTTP/1.1", /only ask and status/],
  ["null", "null", /only ask and status/],
])("refuses %s, and starts no reader", async (_what, line, why) => {
  await start();
  expect((await request(line)).error).toMatch(why);
  expect(started()).toEqual([]);
});

it("runs four readers at once, and starts the next only when one has ended", async () => {
  await start();
  const askers = Array.from({ length: 4 }, () => ask("hang"));
  await until(() => expect(started()).toHaveLength(4));
  const quitter = ask("answer quitter");
  const fifth = ask("answer five");
  const queued = (waiting: number) =>
    until(async () => expect(await request({ op: "status" })).toMatchObject({ reading: 4, waiting }));
  await queued(2);
  quitter.leave();
  await queued(1);
  expect(started()).toHaveLength(4);
  askers[0]!.leave();
  expect((await fifth).text).toContain("five");
  expect(started().filter(({ word, pid }) => word === "hang" && alive(pid))).toHaveLength(3);
});

it("ends a reader that hangs at 120 s, with all it started, and answers one that waited that long", async () => {
  await start(2000);
  const askers = Array.from({ length: 5 }, () => ask("hang"));
  for (const reply of await Promise.all(askers)) expect(reply.error).toMatch(/^No answer in 120 s/);
  await allGone();
  await until(async () => expect(await request({ op: "status" })).toMatchObject({ reading: 0, waiting: 0 }));
});

it("ends the reader at its first answer, and when its asker leaves", async () => {
  await start();
  const { text } = await ask("twice");
  expect(text).toContain("first");
  expect(text).not.toContain("second");
  const asker = ask("hang");
  await until(() => expect(started()).toHaveLength(2));
  asker.leave();
  await allGone();
});

it("ignores a message it does not know, and makes the readers' folder again when a sweep took it", async () => {
  await start();
  expect((await ask("odd one")).text).toContain("one");
  await allGone();
  rmSync(join(dir, "scratch"), { recursive: true });
  expect((await ask("answer swept")).text).toContain("swept");
});

it("answers two desks that ask at the same moment, each from its own reader", async () => {
  await start();
  const [one, two] = await Promise.all([ask("answer for one"), ask("answer for two")]);
  expect(one.text).toContain("for one");
  expect(two.text).toContain("for two");
  expect(new Set(started().map(({ cwd }) => cwd)).size).toBe(2);
});

it("takes the answer of a reader that ends right after it", async () => {
  await start();
  const replies = await Promise.all(Array.from({ length: 12 }, (_, i) => ask(`quick answer ${i}`)));
  expect(replies.filter(({ text }) => !text)).toEqual([]);
});

it("says why there is no answer", async () => {
  const { screen } = await start();
  expect((await ask("failed")).error).toBe("No answer: limited until 14:00");
  expect((await ask("crash")).error).toBe("The web reader ended with no answer (exit 3).");
  await allGone();
  rmSync(join(dir, "bin/pi"));
  expect((await ask("answer")).error).toBe("The web reader did not start: pi is not on PATH.");
  writeFileSync(join(dir, "pi/web-reader.json"), "[]");
  expect((await ask("answer")).error).toMatch(/could not start a reader: it has no model; run bercail update\./);
  await until(() => expect(readdirSync(web)).toEqual([]));
  expect(await request({ op: "status" })).toMatchObject({ reading: 0, waiting: 0 });
  // The reason stays out of the log and off the screen: a page can have a hand in it.
  expect(screen()).toBe("Web holder ready. Searches use Exa's shared quota.\n");
  expect(lines(join(home, ".local/state/bercail/guard-web.jsonl")).map((entry) => Object.keys(entry))).toEqual(
    Array(4).fill(["at", "role", "tool", "outcome", "seconds"]),
  );
});

it("leaves no Claude transcript after a run on Haiku, and no other project's gone", async () => {
  await start();
  const projects = join(home, ".claude/projects");
  mkdirSync(join(projects, "-work-other"), { recursive: true });
  expect((await ask("haiku done")).text).toContain("done");
  await until(() => expect(readdirSync(projects)).toEqual(["-work-other"]));
});

it("killed outright, it loses its questions, its readers end, one in a busy loop too, and the next holder clears what it left", async () => {
  const { holder } = await start();
  const projects = join(home, ".claude/projects");
  const askers = [ask("hang"), ask("spin")];
  await until(() => expect(started()).toHaveLength(2));
  await stop(holder, "SIGKILL");
  expect(await Promise.all(askers)).toEqual([undefined, undefined]);
  await allGone();
  expect(existsSync(socket)).toBe(true);
  const [left] = readdirSync(web);
  mkdirSync(join(projects, `${web}/${left}`.replace(/[^a-zA-Z0-9]/g, "-")), { recursive: true });
  await start();
  expect([readdirSync(web), readdirSync(projects)]).toEqual([[], []]);
  expect((await ask("answer again")).text).toContain("again");
});

it.each(["SIGTERM", "SIGHUP", "SIGINT"] as const)(
  "on %s it ends its readers and leaves nothing behind",
  async (signal) => {
    const { holder } = await start();
    const asker = ask("hang");
    await until(() => expect(started()).toHaveLength(1));
    await stop(holder, signal);
    expect(await asker).toBeUndefined();
    await allGone();
    expect([readdirSync(web), existsSync(socket)]).toEqual([[], false]);
  },
);

it("of two holders started at once, over a dead one's socket, one serves and the other says so and ends", async () => {
  await stop((await start()).holder, "SIGKILL");
  const both = await Promise.all([start(), start()]);
  await until(() => expect(both.filter(({ holder }) => holder.exitCode === 0)).toHaveLength(1));
  expect(both.map(({ screen }) => screen()).sort()).toEqual([
    "A web holder is already running.\n",
    "Web holder ready. Searches use Exa's shared quota.\n",
  ]);
  expect((await ask("answer yes")).text).toContain("yes");
});

it("leaves alone the readers of a holder with another state folder, as one in a sandbox has", async () => {
  await start();
  const asker = ask("hang");
  await until(() => expect(started()).toHaveLength(1));
  await start(undefined, { XDG_STATE_HOME: join(dir, "s") });
  expect(existsSync(started()[0].cwd)).toBe(true);
  asker.leave();
});

it("does not start where others can write to the readers' folders", async () => {
  mkdirSync(join(dir, "scratch"));
  chmodSync(join(dir, "scratch"), 0o777);
  const { screen } = await start();
  await until(() => expect(screen()).toContain("is not a folder only you can write to"));
  expect(existsSync(socket)).toBe(false);
});
