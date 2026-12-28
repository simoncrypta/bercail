// bercail desk prompt / desk answer (src/commands/desk.ts): Shep, for the person,
// reads the confirm a desk's guard waits on and answers it through a file the
// guard reads, never by typing into the desk. In process with a private HOME,
// stand-in hc, bd and entire first on PATH, and the test clock: a fiber plays
// the guard and moves the clock past each 0.2 s poll. tests/desk_answer.bats
// keeps the live proof on a real Pi.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer, Stdio } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { ExitWith } from "../src/commands/failed.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";

// The stand-ins are sh scripts, and the lock is flock's.
const posixOnly = it.effect.skipIf(process.platform === "win32");

let dir: string;
let main: string;
const prompts = () => join(dir, "state/bercail/desk-prompts");
const answerFile = () => join(prompts(), "t9.answer.json");
const taken = () => join(dir, "taken.json");
const log = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
// What is left in the prompts folder besides the prompt and the lock.
const left = () => readdirSync(prompts()).filter((name) => name !== "t9.json" && name !== "t9.answer.lock");
const QUESTION = "Allow this push to origin: main? No keeps it local for the person.";

const terminal = (name: string, role: string) =>
  writeFileSync(
    join(dir, "terms", `${name}.json`),
    JSON.stringify({ address: name, state: "live", labels: { "bercail.role": role, "bercail.space": "sp1" } }),
  );

// The desk agent's record: t9 runs Pi as PID, in a worktree of main.
const record = (fields: Record<string, unknown> = {}) =>
  writeFileSync(
    join(dir, "state/bercail/desk-sessions/t9.json"),
    JSON.stringify({
      address: "t9",
      session: "s1",
      cwd: join(dir, "app.work"),
      harness: "pi",
      issue: "app-12",
      issue_title: "Ship the export",
      space: "sp1",
      args: [],
      pid: process.pid,
      ...fields,
    }),
  );

// The guard's prompt for t9.
const pending = (fields: Record<string, unknown> = {}) =>
  writeFileSync(
    join(prompts(), "t9.json"),
    JSON.stringify({
      v: 1,
      id: "p-1",
      address: "t9",
      pid: process.pid,
      session: "s1",
      cwd: "/w",
      tool: "bash",
      command: "git push origin main",
      reason: QUESTION,
      at: "2026-11-25T10:00:00Z",
      ...fields,
    }),
  );

const git = (...args: Array<string>) => spawnSync("git", args, { encoding: "utf8" });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-answer-"));
  const bin = join(dir, "bin");
  for (const path of [bin, join(dir, "terms"), join(dir, "home"), join(dir, "state/bercail/desk-sessions")]) {
    mkdirSync(path, { recursive: true });
  }
  mkdirSync(prompts(), { mode: 0o700 });
  // hc: `get NAME` prints terms/NAME.json (exit 3 when there is none).
  writeFileSync(
    join(bin, "hc"),
    `#!/bin/sh\n[ "$1" = get ] || exit 0\n[ -f "${dir}/terms/$2.json" ] || exit 3\ncat "${dir}/terms/$2.json"\n`,
    { mode: 0o755 },
  );
  // bd: logs its cwd and argv, one line each.
  writeFileSync(
    join(bin, "bd"),
    `#!/bin/sh\n{ printf 'cwd %s\\n' "$PWD"; printf 'argv'; printf ' [%s]' "$@"; printf '\\n'; } >>"${dir}/bd.log"\n`,
    { mode: 0o755 },
  );
  // entire: trail 3 is the repo R1's.
  writeFileSync(
    join(bin, "entire"),
    `#!/bin/sh\ncase "$1 $2" in\n"repo view") echo '{"id":"R1"}' ;;\n` +
      `"trail show") [ "$3" = 3 ] || exit 1; echo '{"number":3,"title":"Ship","status":"open","repoIds":["R1"],"changes":[]}' ;;\n` +
      "*) exit 2 ;;\nesac\n",
    { mode: 0o755 },
  );
  vi.stubEnv("HOME", join(dir, "home"));
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  vi.stubEnv("PATH", `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`);
  vi.stubEnv("HC_BIN", join(bin, "hc"));
  vi.stubEnv("ENTIRE_BIN", "");
  vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "5");
  // The desk's checkout: a worktree of a main checkout, where the comment goes.
  main = join(dir, "app");
  git("init", "-q", main);
  git("-C", main, "-c", "user.name=test", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "base");
  git("-C", main, "worktree", "add", "-q", "-b", "work", join(dir, "app.work"));
  main = realpathSync(main);
  // This test's own process stands in for the desk's Pi: it is running.
  terminal("t9", "agent");
  record();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const runDesk = (verb: "prompt" | "answer", ...words: Array<string>) =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const args = ["desk", verb, ...words];
    const status = yield* runCli(args).pipe(
      Effect.updateService(Stdio.Stdio, (stdio) => ({ ...stdio, args: Effect.succeed(args) })),
      Effect.match({ onSuccess: () => 0, onFailure: (error) => (error instanceof ExitWith ? error.code : 1) }),
    );
    return {
      status,
      stdout: (yield* TestConsole.logLines).slice(out),
      stderr: (yield* TestConsole.errorLines).slice(err),
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
  );

const desk = (verb: "prompt" | "answer", ...words: Array<string>) =>
  runDesk(verb, ...words).pipe(Effect.map(({ status, ...lines }) => ({ ok: status === 0, ...lines })));

// The guard's part: it takes the answer file, keeps a copy and its mode, and
// writes its receipt with STATUS (none for "swallow"; "away" takes nothing;
// "forged" writes a taken receipt at this answer's path naming another nonce),
// while the clock moves past one poll at a time. Once the command has read and
// removed the receipt the clock stops, so its comment's timeouts never run out.
let takenMode = 0;
type Guard = "taken" | "refused" | "swallow" | "away" | "forged";
const guard = (status: Guard) =>
  Effect.gen(function* () {
    let receipt: string | undefined;
    for (;;) {
      if (status !== "away" && existsSync(answerFile())) {
        takenMode = statSync(answerFile()).mode & 0o777;
        renameSync(answerFile(), taken());
        const { id, nonce, answer } = JSON.parse(readFileSync(taken(), "utf8"));
        if (status !== "swallow") {
          receipt = join(prompts(), `t9.done-${nonce}.json`);
          const fields = status === "refused" ? { status, why: "the prompt closed" } : { status: "taken", answer };
          const named = status === "forged" ? "0".repeat(32) : nonce;
          writeFileSync(receipt, JSON.stringify({ id, nonce: named, ...fields }));
        }
      }
      if (receipt !== undefined && !existsSync(receipt)) {
        return;
      }
      yield* TestClock.adjust("200 millis");
      yield* TestClock.withLive(Effect.sleep("5 millis"));
    }
  }).pipe(Effect.forkChild);

const answered = (status: Guard, ...words: Array<string>) =>
  Effect.gen(function* () {
    const player = yield* guard(status);
    const result = yield* desk("answer", ...words);
    yield* Fiber.interrupt(player);
    return result;
  });

posixOnly("desk prompt prints the waiting prompt with the desk's issue", () =>
  Effect.gen(function* () {
    pending();
    expect(yield* desk("prompt", "t9")).toEqual({
      ok: true,
      stdout: [
        `{"v":1,"id":"p-1","address":"t9","pid":${process.pid},"session":"s1","cwd":"/w","tool":"bash","command":"git push origin main","reason":"${QUESTION}","at":"2026-11-25T10:00:00Z","issue":"app-12","issue_title":"Ship the export"}`,
      ],
      stderr: [],
    });
    expect(yield* desk("prompt", "t9", "x")).toEqual({
      ok: false,
      stdout: [],
      stderr: ['bercail desk prompt: unexpected argument "x"; run bercail desk prompt --help'],
    });
  }),
);

posixOnly("desk prompt fails when no prompt waits, or it belongs to another Pi", () =>
  Effect.gen(function* () {
    const none = ["error: t9 has no guard prompt waiting"];
    expect(yield* desk("prompt", "t9")).toEqual({ ok: false, stdout: [], stderr: none });
    pending({ pid: 1 });
    expect((yield* desk("prompt", "t9")).stderr).toEqual(none);
    pending({ pid: String(process.pid) });
    expect((yield* desk("prompt", "t9")).stderr, "a pid that is text").toEqual(none);
    writeFileSync(join(prompts(), "t9.json"), '{"id": ');
    expect((yield* desk("prompt", "t9")).stderr).toEqual(none);
    pending();
    record({ pid: spawnSync("true").pid });
    expect((yield* desk("prompt", "t9")).stderr).toEqual([
      `error: t9 has no running Pi desk agent (${dir}/state/bercail/desk-sessions/t9.json); start it with bercail-desk-agent`,
    ]);
  }),
);

posixOnly("desk answer with a prompt id that is not the waiting one writes nothing", () =>
  Effect.gen(function* () {
    pending();
    expect(yield* desk("answer", "t9", "yes", "--prompt", "p-0")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["error: the prompt you read is gone; bercail desk prompt t9 shows the one waiting now"],
    });
    expect(left()).toEqual([]);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("desk answer no needs a reason that is more than spaces, Unicode ones too", () =>
  Effect.gen(function* () {
    pending();
    const needs = ["error: a no needs --reason: the desk shows it to its agent"];
    expect((yield* desk("answer", "t9", "no", "--prompt", "p-1")).stderr).toEqual(needs);
    expect((yield* desk("answer", "t9", "no", "--prompt", "p-1", "--reason", " \t 　\n")).stderr).toEqual(needs);
    // bash's [[:space:]] has no no-break space: it is a reason.
    expect((yield* desk("answer", "t9", "no", "--prompt", "p-1", "--reason", "\u00a0", "--dry-run")).stdout[2]).toBe(
      "Why: \u00a0",
    );
    expect(left()).toEqual([]);
  }),
);

posixOnly("desk answer no delivers the answer, waits for the guard to take it, and logs it on the issue once", () =>
  Effect.gen(function* () {
    pending();
    const result = yield* answered("taken", "t9", "no", "--prompt", "p-1", "--reason", "the person pushes it");
    expect(result).toEqual({ ok: true, stdout: ["t9 answered No: git push origin main"], stderr: [] });
    const body = readFileSync(taken(), "utf8");
    const { nonce } = JSON.parse(body);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(body, "jq -c's line").toBe(
      `{"id":"p-1","answer":"no","reason":"the person pushes it","nonce":"${nonce}"}\n`,
    );
    expect(left(), "the receipt is removed").toEqual([]);
    expect(log("bd.log")).toBe(
      `cwd ${main}\nargv [comment] [app-12] [bercail desk answer: answered No to desk t9's guard prompt "${QUESTION}" (its bash: git push origin main): the person pushes it]\n`,
    );
  }),
);

posixOnly("desk answer keeps the actor but drops inherited BD_* from bd comment", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BEADS_ACTOR", "desk");
    vi.stubEnv("BD_ALLOW_MIGRATE", "1");
    vi.stubEnv("BD_ALLOW_REMOTE_MIGRATE", "1");
    vi.stubEnv("BD_OTHER", "");
    writeFileSync(
      join(dir, "bin/bd"),
      `#!/usr/bin/env bash\necho "$1 $BEADS_ACTOR $COLUMNS [\${!BD_*}]" >"${dir}/bd.env"\n`,
    );
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).ok).toBe(true);
    expect(log("bd.env")).toBe("comment desk 32768 []\n");
  }),
);

posixOnly("the answer file is private", () =>
  Effect.gen(function* () {
    pending();
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).ok).toBe(true);
    expect(takenMode).toBe(0o600);
    expect(statSync(prompts()).mode & 0o777).toBe(0o700);
  }),
);

posixOnly("desk answer --dry-run prints the card text and writes nothing", () =>
  Effect.gen(function* () {
    pending();
    const card = `Answer No to desk t9's guard prompt (app-12: Ship the export): ${QUESTION}`;
    expect(
      yield* desk("answer", "t9", "no", "--prompt", "p-1", "--reason", "the person pushes it", "--dry-run"),
    ).toEqual({
      ok: true,
      stdout: [card, "Its bash: git push origin main", "Why: the person pushes it"],
      stderr: [],
    });
    for (const reason of ["--version", "- waiting on deploy"]) {
      const preview = yield* desk("answer", "t9", "no", "--prompt", "p-1", "--reason", reason, "--dry-run");
      const stdout = [card, "Its bash: git push origin main", `Why: ${reason}`];
      expect(preview).toEqual({ ok: true, stdout, stderr: [] });
    }
    expect((yield* desk("answer", "t9", "yes", "--prompt", "p-1", "--dry-run")).stdout).toEqual([
      card.replace("No", "Yes"),
      "Its bash: git push origin main",
    ]);
    record({ issue: "app-12", issue_title: "" });
    expect((yield* desk("answer", "t9", "yes", "--prompt", "p-1", "--dry-run")).stdout[0]).toBe(
      `Answer Yes to desk t9's guard prompt (app-12): ${QUESTION}`,
    );
    record({ issue: null });
    expect((yield* desk("answer", "t9", "yes", "--prompt", "p-1", "--dry-run")).stdout[0]).toBe(
      `Answer Yes to desk t9's guard prompt: ${QUESTION}`,
    );
    expect(readdirSync(prompts())).toEqual(["t9.json"]);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("an answer the guard never takes is withdrawn and nothing is answered", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "0");
    expect(yield* desk("answer", "t9", "yes", "--prompt", "p-1")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["error: desk t9 did not take the answer: its prompt may have closed. Nothing was answered."],
    });
    expect(left()).toEqual([]);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("an answer the guard took without saying what became of it is reported as unknown", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "1");
    expect(yield* answered("swallow", "t9", "yes", "--prompt", "p-1")).toEqual({
      ok: false,
      stdout: [],
      stderr: [
        "error: desk t9 took the answer but did not say what became of it; the outcome is unknown: hc read t9 shows it.",
      ],
    });
    expect(existsSync(taken()), "the guard took it").toBe(true);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("a receipt at this answer's path that names another nonce is not this answer's", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "1");
    expect((yield* answered("forged", "t9", "yes", "--prompt", "p-1")).stderr).toEqual([
      "error: desk t9 took the answer but did not say what became of it; the outcome is unknown: hc read t9 shows it.",
    ]);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("an answer the guard refuses fails with its why and logs nothing", () =>
  Effect.gen(function* () {
    pending();
    expect(yield* answered("refused", "t9", "yes", "--prompt", "p-1")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["error: desk t9 refused the answer: the prompt closed"],
    });
    expect(left()).toEqual([]);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("a credential in the command, its question or the reason never reaches the output or the issue", () =>
  Effect.gen(function* () {
    pending({
      command: "git push https://simon:s3cr3t-tok@github.com/o/r main",
      reason: "Allow this push to https://simon:s3cr3t-tok@github.com/o/r: main?",
    });
    expect(JSON.parse(String((yield* desk("prompt", "t9")).stdout[0]))).toMatchObject({
      command: "git push https://***@github.com/o/r main",
      reason: "Allow this push to https://***@github.com/o/r: main?",
    });
    const reason = ["--reason", "see https://simon:s3cr3t-tok@github.com/o/r"];
    expect((yield* desk("answer", "t9", "no", "--prompt", "p-1", ...reason, "--dry-run")).stdout).toEqual([
      "Answer No to desk t9's guard prompt (app-12: Ship the export): Allow this push to https://***@github.com/o/r: main?",
      "Its bash: git push https://***@github.com/o/r main",
      "Why: see https://***@github.com/o/r",
    ]);
    expect(yield* answered("taken", "t9", "no", "--prompt", "p-1", ...reason)).toEqual({
      ok: true,
      stdout: ["t9 answered No: git push https://***@github.com/o/r main"],
      stderr: [],
    });
    expect(JSON.parse(readFileSync(taken(), "utf8")).reason, "what the desk got").toBe(
      "see https://***@github.com/o/r",
    );
    expect(log("bd.log")).toContain(
      `[bercail desk answer: answered No to desk t9's guard prompt "Allow this push to https://***@github.com/o/r: main?" (its bash: git push https://***@github.com/o/r main): see https://***@github.com/o/r]`,
    );
    expect(log("bd.log")).not.toContain("s3cr3t");
  }),
);

posixOnly("a NUL in the prompt's text is dropped before the credential is masked, as bash's $( ) dropped it", () =>
  Effect.gen(function* () {
    pending({ command: "git pu\u0000sh https://si\u0000mon:tok@github.com/o/r main" });
    expect(JSON.parse(String((yield* desk("prompt", "t9")).stdout[0])).command).toBe(
      "git push https://***@github.com/o/r main",
    );
    expect((yield* desk("answer", "t9", "yes", "--prompt", "p-1", "--dry-run")).stdout[1]).toBe(
      "Its bash: git push https://***@github.com/o/r main",
    );
  }),
);

posixOnly("bd's comment does not wait on what bd leaves running", () =>
  Effect.gen(function* () {
    // One process, not a subshell and its sleep, so the one kill below ends all of it.
    writeFileSync(join(dir, "bin/bd"), `#!/bin/sh\nsleep 5 &\necho $! >"${dir}/late.pid"\n`, { mode: 0o755 });
    pending();
    const started = Date.now();
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).ok).toBe(true);
    expect(Date.now() - started, "back before bd's child ends").toBeLessThan(4000);
  }).pipe(Effect.ensuring(Effect.sync(() => spawnSync("kill", [log("late.pid").trim()])))),
);

posixOnly("a card shows the whole command, and the issue gets it cut to 500 characters", () =>
  Effect.gen(function* () {
    const long = `echo ${"a".repeat(600)}`;
    pending({ command: long });
    expect((yield* desk("answer", "t9", "yes", "--prompt", "p-1", "--dry-run")).stdout[1]).toBe(`Its bash: ${long}`);
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).stdout).toEqual([
      `t9 answered Yes: ${long.slice(0, 500)}…`,
    ]);
    expect(log("bd.log")).toContain(`(its bash: ${long.slice(0, 500)}…)]`);
  }),
);

posixOnly("a URL's credential is the text up to @ with no Unicode space in it, and the cut counts characters", () =>
  Effect.gen(function* () {
    // jq's \s is Unicode's White_Space: an em space or NEL ends the user part; a zero-width space does not.
    const urls = "curl https://u:p@x/ https://a\u2003b@x ftp://a\u0085b@y https://a\u200bb@z ";
    const shown = "curl https://***@x/ https://a\u2003b@x ftp://a\u0085b@y https://***@z ";
    pending({ command: `${urls}${"😀".repeat(600)}`, reason: "Allow\u007f /this/?\n\n" });
    expect((yield* desk("prompt", "t9")).stdout[0]).toContain(
      `"command":"${shown}${"😀".repeat(600)}","reason":"Allow\\u007f /this/?"`,
    );
    const cut = `${shown}${"😀".repeat(500 - Array.from(shown).length)}…`;
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).stdout).toEqual([`t9 answered Yes: ${cut}`]);
    expect(log("bd.log")).toContain(`guard prompt "Allow\u007f /this/?" (its bash: ${cut})]`);
  }),
);

posixOnly("desk answer takes its words only in the one order the guard reads", () =>
  Effect.gen(function* () {
    pending();
    writeFileSync(join(dir, "bin/hc"), `#!/bin/sh\necho "$@" >>"${dir}/hc.log"\nexit 1\n`);
    const usage = { status: 2, stdout: [], stderr: [expect.stringMatching(/^[^\n]+$/)] };
    for (const args of [
      "-- t9 yes --prompt p-1",
      "--prompt p-1 t9 yes",
      "t9 --dry-run yes --prompt p-1",
      "t9 yes --prompt p-1 --prompt p-1",
      "t9 yes --prompt p-1 --dry-run --dry-run",
      "t9 no --prompt p-1 --reason x --reason y",
      "t9 yes --prompt=p-1",
      "t9 yes --prompt=",
      "t9 yes --prompt p-1 --reason=",
      "t9 yes --prompt p-1 --dry-run=false",
      "t9 yes --prompt p-1 --no-dry-run",
      "t9 no --prompt p-1 --reason=x",
      "--reason no t9 yes --prompt p-1",
      "t9 yes --reason x --prompt p-1",
      "t9 no --prompt p-1 --dry-run --reason x",
      "t9 yes --prompt p-1 --reason",
      "t9 yes --prompt p-1 --dry-run extra",
      "--dry-run yes --prompt p-1",
      "-t9 yes --prompt p-1",
      "t9 Yes --prompt p-1",
    ]) {
      expect(yield* runDesk("answer", ...args.split(" ")), args).toEqual(usage);
    }
    expect(log("hc.log")).toBe("");
    expect(readdirSync(prompts())).toEqual(["t9.json"]);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("an answer while a bash flock holds the desk's answer lock writes nothing", () =>
  Effect.gen(function* () {
    pending();
    const lock = join(prompts(), "t9.answer.lock");
    const held = join(dir, "held");
    const holder = spawn("bash", [
      "-c",
      'exec {fd}>>"$1" && flock -x "$fd" && : >"$2" && exec sleep 30',
      "_",
      lock,
      held,
    ]);
    while (!existsSync(held)) {
      yield* TestClock.withLive(Effect.sleep("10 millis"));
    }
    const result = yield* desk("answer", "t9", "yes", "--prompt", "p-1");
    holder.kill();
    expect(result).toEqual({
      ok: false,
      stdout: [],
      stderr: ["error: another answer to desk t9 waits for its guard; bercail desk prompt t9 shows what waits now"],
    });
    expect(left()).toEqual([]);
  }),
);

posixOnly("a second answer while the first waits for the guard writes nothing", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "1");
    const first = yield* desk("answer", "t9", "yes", "--prompt", "p-1").pipe(Effect.forkChild);
    while (!existsSync(answerFile())) {
      yield* TestClock.withLive(Effect.sleep("5 millis"));
    }
    expect((yield* desk("answer", "t9", "no", "--prompt", "p-1", "--reason", "x")).stderr).toEqual([
      "error: another answer to desk t9 waits for its guard; bercail desk prompt t9 shows what waits now",
    ]);
    expect(JSON.parse(readFileSync(answerFile(), "utf8")).answer, "the first answer stays").toBe("yes");
    const clock = yield* guard("away");
    // Its lines are the ones printed since it started: the second's, then its own.
    expect((yield* Fiber.join(first)).stderr.at(-1)).toMatch(/did not take the answer/);
    yield* Fiber.interrupt(clock);
  }),
);

posixOnly("a wait that is no whole number of seconds is refused before anything is written", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "1.5");
    expect(yield* desk("answer", "t9", "yes", "--prompt", "p-1")).toEqual({
      ok: false,
      stdout: [],
      stderr: ["error: BERCAIL_DESK_ANSWER_WAIT is whole seconds, not 1.5"],
    });
    expect(readdirSync(prompts()), "not even the lock").toEqual(["t9.json"]);
  }),
);

posixOnly("another writer's receipt for the same prompt is not this answer's", () =>
  Effect.gen(function* () {
    pending();
    vi.stubEnv("BERCAIL_DESK_ANSWER_WAIT", "0");
    const other = join(prompts(), `t9.done-${"0".repeat(32)}.json`);
    writeFileSync(other, JSON.stringify({ id: "p-1", nonce: "0".repeat(32), status: "taken", answer: "no" }));
    expect((yield* desk("answer", "t9", "yes", "--prompt", "p-1")).stderr[0]).toMatch(/did not take the answer/);
    expect(existsSync(other), "the other receipt stays").toBe(true);
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("a desk on a trail logs the answer in the trail's comments, not bd", () =>
  Effect.gen(function* () {
    git("-C", main, "remote", "add", "origin", "entire://entire.example/et/proj/app");
    record({ issue: "trail:3" });
    pending();
    expect(yield* answered("taken", "t9", "yes", "--prompt", "p-1", "--reason", "on the trail")).toEqual({
      ok: true,
      stdout: ["t9 answered Yes: git push origin main"],
      stderr: [],
    });
    const jobs = join(dir, "state/bercail/jobs");
    const file = readdirSync(jobs, { recursive: true, encoding: "utf8" }).find((name) =>
      name.endsWith("3.comments.jsonl"),
    );
    expect(JSON.parse(readFileSync(join(jobs, file ?? ""), "utf8")).text).toBe(
      `bercail desk answer: answered Yes to desk t9's guard prompt "${QUESTION}" (its bash: git push origin main): on the trail`,
    );
    expect(log("bd.log")).toBe("");
    // A trail of another repo: answered, and the line to log by hand.
    record({ issue: "trail:4" });
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).stderr).toEqual([
      `error: answered, but bercail could not comment on trail:4 in ${main}; log it by hand: printf '%s' bercail\\ desk\\ answer:\\ answered\\ Yes\\ to\\ desk\\ t9\\'s\\ guard\\ prompt\\ \\"Allow\\ this\\ push\\ to\\ origin:\\ main\\?\\ No\\ keeps\\ it\\ local\\ for\\ the\\ person.\\"\\ \\(its\\ bash:\\ git\\ push\\ origin\\ main\\) | bercail job comment trail:4 --repo ${main}`,
    ]);
  }),
);

posixOnly("a desk with no issue is answered with a note and no comment", () =>
  Effect.gen(function* () {
    record({ issue: "" });
    pending();
    expect(yield* answered("taken", "t9", "yes", "--prompt", "p-1")).toEqual({
      ok: true,
      stdout: ["t9 answered Yes: git push origin main"],
      stderr: ["warning: desk t9 has no issue in its record, so the answer is logged nowhere"],
    });
    expect(log("bd.log")).toBe("");
  }),
);

posixOnly("a failed comment says the answer went through and how to log it by hand", () =>
  Effect.gen(function* () {
    writeFileSync(join(dir, "bin/bd"), "#!/bin/sh\nexit 1\n");
    pending({ reason: "Push it?" });
    // A tab is not printable: bash's %q writes the line as $'...'.
    expect(yield* answered("taken", "t9", "no", "--prompt", "p-1", "--reason", "it's\tlate ~ok")).toEqual({
      ok: false,
      stdout: ["t9 answered No: git push origin main"],
      stderr: [
        `error: answered, but bd could not comment on app-12 in ${main}; log it by hand: (cd ${main} && bd comment app-12 $'bercail desk answer: answered No to desk t9\\'s guard prompt "Push it?" (its bash: git push origin main): it\\'s\\tlate ~ok')`,
      ],
    });
    record({ cwd: join(dir, "nowhere") });
    expect((yield* answered("taken", "t9", "yes", "--prompt", "p-1")).stderr).toEqual([
      `error: answered, but ${dir}/nowhere is no git checkout, so nothing went on app-12; log it there by hand: bercail desk answer: answered Yes to desk t9's guard prompt "Push it?" (its bash: git push origin main)`,
    ]);
  }),
);

posixOnly("only a live desk takes an answer", () =>
  Effect.gen(function* () {
    terminal("t8", "bstack-builder");
    expect((yield* desk("answer", "t8", "yes", "--prompt", "p-1")).stderr).toEqual([
      "error: t8 is not a live desk; only a desk (label bercail.role=agent) has a guard prompt",
    ]);
    expect((yield* desk("prompt", "t7")).stderr).toEqual(["error: no live terminal t7 (hc ls lists them)"]);
  }),
);
