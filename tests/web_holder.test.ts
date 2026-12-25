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

// Exa for the holder's fetch, which refuses a key as exa-refuses says and echoes one it takes, the
// holder's 120 s limit cut to TEST_LIMIT where a test sets one, and a full disk with TEST_FULL.
const PRELOAD = `
import fs, { appendFileSync, existsSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
if (process.env.TEST_FULL) {
  fs.writeFileSync = () => { throw Object.assign(new Error("full"), { code: "ENOSPC" }); };
  syncBuiltinESMExports();
}
const later = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...args) => later(run, ms === 120_000 ? Number(process.env.TEST_LIMIT) : ms, ...args);
globalThis.fetch = async (url, { headers, body }) => {
  appendFileSync(process.env.HOME + "/exa.jsonl", JSON.stringify({ url, headers, body: JSON.parse(body) }) + "\\n");
  const key = headers["x-api-key"];
  const refuses = process.env.HOME + "/exa-refuses";
  const refused = key && existsSync(refuses) && JSON.parse(readFileSync(refuses, "utf8"));
  if (refused?.status) return new Response("no", { status: refused.status });
  const text = refused?.text ?? "Title: found" + (key ? " for " + key : "");
  return Response.json({ id: 1, result: { isError: Boolean(refused), content: [{ type: "text", text }] } });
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
  op(`echo ${KEY}`);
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

const REF = "op://Personal/My Exa/credential";
const KEY = "exa-own-0123456789";
// A fake op that records each call and what it was given, then runs BODY.
const op = (body: string) =>
  writeFileSync(
    join(dir, "bin/op"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >>"$HOME/op-calls"\n/usr/bin/env >"$HOME/op-env"\n${body}\n`,
    { mode: 0o755 },
  );
const opCalls = () => {
  const file = join(home, "op-calls");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};
// Until the test writes home/go, or is over.
const WAIT = 'while [ -d "$HOME" ] && [ ! -e "$HOME/go" ]; do /bin/sleep 0.05; done';

// From inside a repo, with a key and secrets around that no reader may get.
async function start(limit = 120_000, env: NodeJS.ProcessEnv = {}, ...ref: string[]) {
  const program = ["--import", join(dir, "preload.mjs"), join(dir, "pi/web-holder.ts"), ...ref];
  const holder = spawn(process.execPath, program, {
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
  await vi.waitFor(() => expect(screen).toMatch(/Searches use|already running|only you can/), 10_000);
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
// As from a desk that has a service account, in either variable.
const DESK_OP = { OP_SERVICE_ACCOUNT_TOKEN: "ops_desk", BERCAIL_OP_SERVICE_ACCOUNT: "/desk/token" };
const startWithKey = (limit?: number) => start(limit, DESK_OP, REF);
const status = () => request({ op: "status" });
const marker = () => join(socket, "../key-stopped");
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
const READY = "Web holder ready.\nSearches use Exa's shared quota: it started with no [bstack] exa_key_ref.\n";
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
  expect(text).toMatch(/^Read by fake\/model: 2 pages in \d+ s, no search\.\nUntrusted text/);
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
      quota: "",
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
  expect(opCalls()).toEqual([]);
  expect(await status()).toEqual({
    reading: expect.any(Number),
    waiting: 0,
    quota: "Exa's shared quota",
    why: "it started with no [bstack] exa_key_ref",
    stale: false,
  });
});

it("asks 1Password once for the key, searches with it, and lets it out nowhere else", async () => {
  op(`${WAIT}\necho ${KEY}`);
  const { holder, screen } = await startWithKey();
  await until(() => expect(opCalls()).toEqual([`read ${REF}`]));
  expect(readFileSync(join(home, "op-env"), "utf8")).not.toMatch(/ops_desk|\/desk\/token/);
  // Searches do not wait for the approval, and the marker is there before it.
  expect((await ask("search early")).text).toContain("searches on Exa's shared quota.");
  expect(await status()).toMatchObject({ quota: "Exa's shared quota", why: "waiting for 1Password's approval" });
  expect(existsSync(marker())).toBe(true);
  writeFileSync(join(home, "go"), "");
  await until(async () => expect(await status()).toMatchObject({ quota: "your own Exa quota", why: "" }));
  expect(existsSync(marker())).toBe(false);

  const askers = await Promise.all([ask("search one"), ask("search two")]);
  for (const { text } of askers) {
    expect(text).toContain("searches on your own Exa quota.");
    expect(text).toContain("found for [REDACTED]");
  }
  const logged = lines(join(home, ".local/state/bercail/guard-web.jsonl"));
  expect(logged.map(({ quota }) => quota)).toEqual(["Exa's shared quota", "your own Exa quota", "your own Exa quota"]);
  const sent = lines(join(home, "exa.jsonl"));
  expect(sent.map(({ headers }) => headers["x-api-key"])).toEqual([undefined, KEY, KEY]);
  expect(opCalls()).toHaveLength(1);
  // Its arguments and environment, as any process of the person's can list them.
  const listed = execFileSync("ps", ["eww", "-o", "command", "-p", String(holder.pid)], { encoding: "utf8" });
  expect(listed).toContain(REF);
  // readers.jsonl holds each reader's arguments and environment.
  rmSync(join(home, "exa.jsonl"));
  const files = [home, web].flatMap((root) =>
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1")),
  );
  expect(files.length).toBeGreaterThan(3);
  for (const text of [screen(), JSON.stringify(askers), listed, ...files]) expect(text.includes(KEY)).toBe(false);
});

it("killed while it asks, it does not ask again at its next start", async () => {
  op(WAIT);
  const { holder } = await startWithKey();
  await until(() => expect(opCalls()).toHaveLength(1));
  await stop(holder, "SIGKILL");
  await startWithKey();
  expect((await status()).why).toBe("the holder ended before 1Password answered; run bercail web restart");
  expect((await ask("search still")).text).toContain("searches on Exa's shared quota.");
  expect(opCalls()).toHaveLength(1);
});

it("does not ask when it cannot write the marker first", async () => {
  await start(undefined, { TEST_FULL: "1" }, REF);
  expect((await status()).why).toBe(`cannot write ${marker()}; run bercail web restart`);
  expect((await ask("search still")).text).toContain("searches on Exa's shared quota.");
  expect(opCalls()).toEqual([]);
});

it("ends its op with itself, and leaves the marker as it was", async () => {
  op(`echo $$ >"$HOME/op-pid"\n${WAIT}`);
  const { holder } = await startWithKey();
  const pid = await vi.waitFor(() => Number(readFileSync(join(home, "op-pid"), "utf8")) || expect.fail());
  await stop(holder, "SIGHUP");
  await until(() => expect(alive(pid)).toBe(false));
  expect(readFileSync(marker(), "utf8")).toBe("the holder ended before 1Password answered\n");
});

it.each([
  ["a refusal", "echo 'authorization prompt dismissed, secret-words' >&2; exit 1", "1Password was not approved"],
  [
    "1Password not running",
    "echo 'cannot connect to 1Password app, make sure it is running' >&2; exit 1",
    "1Password is not running, or its command-line integration is off",
  ],
  [
    "a wrong reference",
    `echo "could not read secret: \\"x\\" isn't an item in the vault, secret-words" >&2; exit 1`,
    "[bstack] exa_key_ref names no field in 1Password",
  ],
  ["another failure", "echo secret-words >&2; exit 6", "op read failed (6)"],
  ["an empty field", "echo", "the field [bstack] exa_key_ref names holds no key"],
  ["a field that is no key", "echo secret-words and more", "the field [bstack] exa_key_ref names holds no key"],
  ["an op that never ends", "exec /bin/sleep 5", "1Password did not answer in 2 minutes"],
  ["no op", undefined, "1Password's op is not on PATH"],
])("after %s it stays on the shared quota, says why, and never asks again", async (_what, body, why) => {
  if (body) op(body);
  else rmSync(join(dir, "bin/op"));
  const first = await startWithKey(body?.includes("sleep") ? 300 : undefined);
  const stopped = { quota: "Exa's shared quota", why: `${why}; run bercail web restart` };
  await until(async () => expect(await status()).toMatchObject(stopped));
  expect(readFileSync(marker(), "utf8")).toBe(`${why}\n`);
  expect(statSync(marker()).mode & 0o777).toBe(0o600);
  await stop(first.holder, "SIGTERM");
  op(`echo ${KEY}`);
  const calls = opCalls().length;
  expect(calls).toBeLessThanOrEqual(1);
  const next = await startWithKey();
  expect(await status()).toMatchObject(stopped);
  expect(opCalls()).toHaveLength(calls);
  expect(first.screen() + next.screen()).not.toContain("secret-words");
});

it.each([
  ["HTTP 401", { status: 401 }, "Exa refused the key"],
  ["401 in its reply", { text: "web_search_exa error (401): Invalid API key" }, "Exa refused the key"],
  ["402 in its reply", { text: "web_search_exa error (402): no" }, "the Exa key has no credits or budget left"],
])("drops a key Exa refuses with %s, and answers from the shared quota", async (_what, refusal, why) => {
  writeFileSync(join(home, "exa-refuses"), JSON.stringify(refusal));
  const { holder } = await startWithKey();
  await until(async () => expect((await status()).quota).toBe("your own Exa quota"));
  const { text } = await ask("search it");
  expect(text).toContain("searches on Exa's shared quota.");
  expect(text).toContain("Title: found");
  const stopped = { quota: "Exa's shared quota", why: `${why}; run bercail web restart` };
  expect(await status()).toMatchObject(stopped);
  await stop(holder, "SIGTERM");
  await startWithKey();
  expect(await status()).toMatchObject(stopped);
  expect(opCalls()).toHaveLength(1);
});

it.each([
  ["HTTP 403", { status: 403 }],
  ["HTTP 429", { status: 429 }],
  ["HTTP 500", { status: 500 }],
  ["403 in its reply", { text: "web_search_exa error (403): blocked query" }],
])("keeps its key after %s, which says nothing of the key", async (_what, refusal) => {
  writeFileSync(join(home, "exa-refuses"), JSON.stringify(refusal));
  await startWithKey();
  await until(async () => expect((await status()).quota).toBe("your own Exa quota"));
  expect((await ask("search it")).text).toContain('"isError":true');
  expect((await status()).quota).toBe("your own Exa quota");
  expect(existsSync(marker())).toBe(false);
});

it("says it is stale once the code that holds the key changes, not for the guard's", async () => {
  await start();
  writeFileSync(join(dir, "pi/extensions/guard.ts"), "// new\n", { flag: "a" });
  expect((await status()).stale).toBe(false);
  for (const file of ["web-holder.ts", "extensions/exa.ts"]) {
    const before = readFileSync(join(dir, "pi", file));
    writeFileSync(join(dir, "pi", file), "// new\n", { flag: "a" });
    expect((await status()).stale, file).toBe(true);
    writeFileSync(join(dir, "pi", file), before);
  }
  expect((await status()).stale).toBe(false);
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
  expect(screen()).toBe(READY);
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
  expect(both.map(({ screen }) => screen()).sort()).toEqual(["A web holder is already running.\n", READY]);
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
