// A desk's guard prompt answered from outside the desk (bercail desk answer), and a desk's
// push of its own branch, which asks nothing. No Pi process, no hc: the extension's handlers
// with stand-ins, and the prompt files under this file's own XDG_STATE_HOME (tests/setup.ts).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import guard, {
  type DeskPrompt,
  type GuardInput,
  confirmOrAnswer,
  decideBash,
  defaultPolicy,
  deskPrompts,
  deskQuestion,
  changedFacts,
  guardOperation,
  pinOperation,
  runOf,
} from "../bstack/pi/extensions/guard.ts";
import { brief } from "../bstack/pi/guard-ask.ts";

const none = { "/work": defaultPolicy, "/other": defaultPolicy };
const own = { path: "/work", branch: "feature", mapped: false };
const desk: GuardInput = {
  role: "",
  hasUI: true,
  cwd: "/work",
  policies: none,
  branches: { "/work": "feature" },
  graphiteAliases: [],
  deskBranch: own,
  alone: true,
};

const decided = (command: string, input: GuardInput = desk) => decideBash(command, input);

test("a desk pushes the branch its handoff record names to origin without asking", () => {
  for (const command of [
    "git push origin feature",
    "git push -u origin feature",
    "git push --set-upstream origin HEAD",
    "git push origin refs/heads/feature",
    "git push origin HEAD:refs/heads/feature",
    "git push origin refs/heads/feature:refs/heads/feature",
  ])
    expect(decided(command), command).toStrictEqual({
      action: "allow",
      approved: ["a desk pushes its own branch (feature), which its handoff record names"],
    });
});

test("a desk's push of anything but its own branch, to origin, from its worktree, asks as before", () => {
  for (const command of [
    "git push origin main",
    "git push origin feature main",
    "git push origin HEAD:main",
    "git push origin other",
    "git push upstream feature",
    "git push https://example.com/r.git feature",
    "git push origin",
    "git push",
    "git push --repo=https://example.com/r.git origin feature",
    "git push --prune origin feature",
    "git push --tags origin feature",
    "git push --follow-tags origin feature",
    "git push --all origin",
    "git push origin :feature",
    "git push --delete origin feature",
    "git push origin feature:",
    "git push origin 'refs/heads/*:refs/heads/*'",
    "git -C /other push origin feature",
    "git -c remote.origin.url=https://example.com/r.git push origin feature",
    "git --git-dir=/work/.git push origin feature",
    // Without the live guard's path check, the spelling alone proves nothing.
    "git -C /work push origin feature",
    // A short :dst may resolve to a tag of that name on the remote.
    "git push origin HEAD:feature",
    "git push origin feature:feature",
    // Another source to the desk's branch is not its own branch.
    "git push origin main:feature",
    "git push origin other:refs/heads/feature",
    "git push origin refs/tags/v1:refs/heads/feature",
    "git push origin feature:feature main:feature",
  ])
    expect(decided(command).action, command).toBe("ask");
  // Not the whole command, or not the only tool call of its message: what runs beside it
  // may change what deskBranchAt read.
  expect(decided("git status && git push origin feature").action).toBe("ask");
  expect(decided("git push origin feature", { ...desk, alone: false }).action).toBe("ask");
  // On another branch, HEAD is not the desk's.
  expect(decided("git push origin HEAD", { ...desk, branches: { "/work": "other" } }).action).toBe("ask");
  // Force stays refused.
  expect(decided("git push --force origin feature").action).toBe("block");
  expect(decided("git push origin +feature").action).toBe("block");
});

test("where git config maps a refspec with no :dst, a desk's own push names its destination", () => {
  const mapped = { ...desk, deskBranch: { ...own, mapped: true } };
  expect(decided("git push origin feature", mapped).action).toBe("ask");
  expect(decided("git push origin HEAD", mapped).action).toBe("ask");
  expect(decided("git push origin HEAD:refs/heads/feature", mapped).action).toBe("allow");
});

test("only a desk's lead pushes its own branch unasked: a builder or a desk with no record asks", () => {
  expect(decided("git push origin feature", { ...desk, role: "bstack-builder" }).action).toBe("ask");
  expect(decided("git push origin feature", { ...desk, deskBranch: undefined }).action).toBe("ask");
});

test("bercail desk answer is Shep's: a No or a --dry-run runs, a Yes asks, every other role is refused", () => {
  const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
  const shep = { ...desk, role: "shep", deskBranch: undefined };
  const no = `bercail desk answer t1 no --prompt ${id} --reason 'the job says no push'`;
  expect(decided(no, shep)).toMatchObject({ action: "allow", warnings: [expect.stringMatching(/^You answered No/)] });
  expect(decided(`bercail desk answer t1 yes --prompt ${id} --dry-run`, shep)).toStrictEqual({ action: "allow" });
  expect(decided(`bercail desk answer t1 yes --prompt ${id}`, shep)).toMatchObject({ action: "ask" });
  // Any other shape is refused, even for a No: the CLI could read it as another answer.
  for (const odd of [
    `bercail desk answer t1 no --prompt ${id} --reason x > /tmp/out`,
    `echo hi && bercail desk answer t1 no --prompt ${id} --reason x`,
    `bercail desk answer --reason no t1 yes --prompt ${id}`,
    `bercail desk answer t1 yes --prompt ${id} --reason --dry-run`,
    `bercail desk answer t1 yes --prompt ${id} --reason x`,
    `bercail desk answer t1 no --prompt ${id}`,
    `bercail desk answer t1 yes --dry-run --prompt ${id}`,
    `bercail desk answer -x yes --prompt ${id} --dry-run`,
    `sh -c 'bercail desk answer t1 no --prompt ${id} --reason x'`,
  ])
    expect(decided(odd, shep), odd).toMatchObject({
      action: "block",
      reason: expect.stringMatching(/runs only alone/),
    });
  expect(decided(`bercail desk answer t1 no --prompt ${id} --reason --dry-run`, shep).action).toBe("allow");
  for (const role of ["", "bstack-builder", "autopilot", "shep-bg", "discuss", "judge"])
    for (const command of [
      no,
      `bercail desk answer t1 yes --prompt ${id}`,
      `env X=1 /usr/bin/bercail desk answer t1 yes`,
      `bercail desk >/dev/null answer t1 yes --prompt ${id}`,
      `bercail desk 2>&1 answer t1 yes --prompt ${id}`,
      `bercail --x desk answer t1 yes`,
      `bercail desk > /dev/null answer t1 yes --prompt ${id}`,
      `bash bin/bercail desk answer t1 yes --prompt ${id}`,
      `bash -x bin/bercail desk answer t1 yes --prompt ${id}`,
      `bash -o errexit +O extglob -- bin/bercail desk answer t1 yes --prompt ${id}`,
      `bash -xo errexit bin/bercail desk answer t1 yes --prompt ${id}`,
      `xargs bercail desk answer t1 yes --prompt`,
    ])
      expect(decided(command, { ...shep, role }), `${role}: ${command}`).toMatchObject({
        action: "block",
        reason: expect.stringMatching(/^Answering a desk's guard prompt is Shep's/),
      });
});

test("bercail desk prompt, even for a desk named answer, is a read any role runs", () => {
  for (const command of [
    "bercail desk prompt answer",
    "bercail desk prompt t1 > /dev/null",
    "bercail desk prompt answer 2>&1",
    // bercail desk answer as data, not as the program run.
    "printf %s bercail desk answer",
    "echo bercail desk answer t1 yes",
  ])
    expect(decided(command, { ...desk, deskBranch: undefined }), command).toStrictEqual({ action: "allow" });
});

// Shep restarts stale idle desks after an update without asking (lib/desk.sh refuses a busy one).
test("Shep restarts a desk with bercail desk restart, and no card", () => {
  expect(decided("bercail desk restart t1", { ...desk, role: "shep", deskBranch: undefined })).toStrictEqual({
    action: "allow",
  });
});

test("a desk answer's Yes goes to a card only as bercail desk answer DESK yes --prompt ID", () => {
  const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
  expect(guardOperation(`bercail desk answer t1 yes --prompt ${id}`, "/work", "/home")).toStrictEqual({
    kind: "command",
    dir: "/work",
    argv: ["bercail", "desk", "answer", "t1", "yes", "--prompt", id],
  });
  for (const command of [
    `bercail desk answer t1 yes --prompt ${id} --reason x`,
    `bercail desk answer t1 yes --prompt not-an-id`,
    `bercail desk answer t1 --prompt ${id} yes`,
    `bercail desk answer t1 maybe --prompt ${id}`,
  ])
    expect(typeof guardOperation(command, "/work", "/home"), command).toBe("string");
});

test("a desk answer's card pins the prompt waiting now, in the desk's worktree, with what its dry run says", async () => {
  const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
  const reads: string[][] = [];
  const read = (prompt: object) => async (command: string, args: string[], cwd: string) => {
    reads.push([command, ...args, `@${cwd}`]);
    return args[1] === "prompt" ? JSON.stringify(prompt) : "Answer Yes to desk t1's guard prompt";
  };
  const op = { kind: "command" as const, dir: "/", argv: ["bercail", "desk", "answer", "t1", "yes", "--prompt", id] };
  expect(await pinOperation(op, read({ id, cwd: "/" }))).toStrictEqual({
    kind: "command",
    dir: "/",
    argv: ["bercail", "desk", "answer", "t1", "yes", "--prompt", id],
    answer: "Answer Yes to desk t1's guard prompt",
  });
  expect(reads).toStrictEqual([
    ["bercail", "desk", "prompt", "t1", "@/"],
    ["bercail", "desk", "answer", "t1", "yes", "--prompt", id, "--dry-run", "@/"],
  ]);
  // Another prompt waits now: nothing pins.
  await expect(pinOperation(op, read({ id: "other", cwd: "/" }))).rejects.toThrow(/another prompt waiting now/);
});

test("a desk answer's card pinned in Shep's session pins the same in its worker, which runs its own bercail", async () => {
  const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
  const read = async (_command: string, args: string[]) =>
    args[1] === "prompt" ? JSON.stringify({ id, cwd: "/" }) : "Answer Yes to desk t1's guard prompt";
  const op = { kind: "command" as const, dir: "/", argv: ["bercail", "desk", "answer", "t1", "yes", "--prompt", id] };
  // Shep's session leaves BERCAIL_BIN unset; bin/bercail guard sets it to its own path.
  vi.stubEnv("BERCAIL_BIN", undefined);
  const asked = await pinOperation(op, read);
  vi.stubEnv("BERCAIL_BIN", "/opt/bercail/bin/bercail");
  expect(changedFacts(asked, await pinOperation(op, read))).toStrictEqual([]);
  expect(runOf(asked)).toStrictEqual({
    argv: ["/opt/bercail/bin/bercail", "desk", "answer", "t1", "yes", "--prompt", id],
    cwd: "/",
  });
});

// bercail-j89f: Shep answered Yes to entire update --help under the read-only Entire rule, though
// the desk's prompt said the guard could not read it; the card led with how its worker runs.
test("a desk answer's card starts with the desk's own prompt, before what its worker runs", () => {
  const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
  const asked =
    "Answer Yes to desk t1's guard prompt (x-1: Fix it): Allow this push to origin: main?\nIts bash: git push origin main";
  const argv = ["bercail", "desk", "answer", "t1", "yes", "--prompt", id];
  const ticket = {
    v: 1 as const,
    id: "abc",
    at: "2026-12-19T10:00:00.000Z",
    expires: "2026-12-19T11:00:00.000Z",
    command: argv.join(" "),
    cwd: "/",
    reason: "Answer Yes to a desk's guard prompt?",
    op: { kind: "command" as const, dir: "/", argv },
    facts: { kind: "command" as const, dir: "/work", argv, answer: asked },
    shep: { terminal: "shep", session: "s1" },
  };
  const text = brief(ticket, { defaults: false, why: "a desk answer waits for you" });
  expect(text.startsWith(`${asked}\nShep ran: ${argv.join(" ")}. On Allow,`), text).toBe(true);
  expect(text.split(asked)).toHaveLength(2);
});

test("Shep's Yes to a desk prompt the guard cannot read is refused at once, with the prompt, and no card", async () => {
  fresh();
  const id = "0b7f3c1e-2a4d-4e5f-8a9b-0c1d2e3f4a5b";
  const asked = "Allow this entire command? bercail does not know update as one of entire's commands.";
  const bin = mkdtempSync(join(tmpdir(), "desk-answer-"));
  // bercail desk prompt as the CLI prints it, and a log of every call.
  const prompt = (may: string[]) =>
    writeFileSync(
      join(bin, "bercail"),
      `#!/bin/sh\necho "$*" >> "${bin}/calls"\n[ "$2" = prompt ] && cat <<'EOF'\n${JSON.stringify({ id, cwd: "/", reason: asked, may })}\nEOF\n`,
      { mode: 0o755 },
    );
  vi.stubEnv("BERCAIL_BIN", join(bin, "bercail"));
  vi.stubEnv("BERCAIL_ROLE", "shep");
  vi.stubEnv("HC_TERMINAL_ID", "shep");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (_program: string) => ({ code: 1, stdout: "", stderr: "no hc here" }));
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: "/", ui: {}, sessionManager: { getSessionId: () => "s1" } };
  const yes = (call: string) =>
    handlers.tool_call(
      { toolName: "bash", toolCallId: call, input: { command: `bercail desk answer t1 yes --prompt ${id}` } },
      ctx,
    );
  const asks = join(process.env.XDG_STATE_HOME!, "bercail/guard-asks");
  rmSync(asks, { recursive: true, force: true });
  try {
    for (const may of [["unknown"], ["publish", "unknown"]]) {
      prompt(may);
      rmSync(join(bin, "calls"), { force: true });
      expect(await yes("y"), may.join()).toStrictEqual({
        block: true,
        reason:
          `Shep may not answer Yes to desk t1's guard prompt, under any rule: the guard cannot read what its command does. ` +
          `It asked: ${asked} Answer No with a reason (bercail desk answer t1 no --prompt ${id} --reason "<why>"), or leave it to the person.`,
      });
      // Nothing past the prompt's read: no dry run, no ticket, no worker.
      expect(readFileSync(join(bin, "calls"), "utf8")).toBe("desk prompt t1\n");
      expect(existsSync(asks) ? readdirSync(asks) : []).toStrictEqual([]);
      expect(exec.mock.calls.filter(([program]) => program === "hc")).toStrictEqual([]);
    }
    // A prompt the guard read goes on toward its card as before.
    prompt(["publish"]);
    rmSync(join(bin, "calls"), { force: true });
    const handed = (await yes("p")) as { reason: string };
    expect(handed.reason).not.toMatch(/Shep may not answer Yes/);
    expect(readFileSync(join(bin, "calls"), "utf8")).toContain(`desk answer t1 yes --prompt ${id} --dry-run`);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

// A prompt as the desk's guard publishes it, and a confirm the test settles by hand.
function asking(id = "11111111-2222-4333-8444-555555555555"): DeskPrompt {
  return {
    v: 1,
    id,
    address: "t1",
    pid: process.pid,
    session: "s1",
    cwd: "/work",
    tool: "bash",
    command: "git push origin main",
    reason: "Allow this push to origin: main? No keeps it local for the person.",
    may: ["publish"],
    at: "2026-11-25T00:00:00.000Z",
  };
}

function dialog() {
  let settle!: (yes: boolean) => void;
  let signal: AbortSignal | undefined;
  const confirm = vi.fn((_title: string, _message: string, opts?: { signal?: AbortSignal }) => {
    signal = opts?.signal;
    return new Promise<boolean>((done) => {
      settle = done;
      signal?.addEventListener("abort", () => done(false));
    });
  });
  return { confirm, person: (yes: boolean) => settle(yes), aborted: () => signal?.aborted ?? false };
}

const files = (name: string) => join(deskPrompts(), `t1.${name}.json`);
const nonce = "0123456789abcdef0123456789abcdef";
// An answer as bercail desk answer writes it, with its writer's nonce unless the body names one.
const answer = (body: object) => writeFileSync(files("answer"), JSON.stringify({ nonce, ...body }));
const done = (n = nonce) => JSON.parse(readFileSync(files(`done-${n}`), "utf8"));
const receipts = () => readdirSync(deskPrompts()).filter((name) => name.startsWith("t1.done"));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((wait) => setTimeout(wait, 5));
  expect(ok()).toBe(true);
};

function fresh() {
  vi.stubEnv("BERCAIL_DESK_ANSWER_POLL_MS", "5");
  rmSync(deskPrompts(), { recursive: true, force: true });
}

test("a desk's command with two asks shows and stores no prompt, and its refusal is logged", async () => {
  fresh();
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (_cmd: string, args: string[]) => ({
    code: 0,
    stdout: JSON.stringify({ repo: args.at(-1), policy: { push: "ask", agent_may_release: false } }),
    stderr: "",
  }));
  const stored: boolean[] = [];
  const confirm = vi.fn(async () => {
    stored.push(existsSync(join(deskPrompts(), "t1.json")));
    return true;
  });
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const run = (command: string, hasUI = true) =>
    handlers.tool_call(
      { toolName: "bash", toolCallId: "p1", input: { command } },
      { hasUI, cwd: "/work", ui: { confirm }, sessionManager: { getSessionId: () => "s1" } },
    );
  const two = "git push origin main; bercail cleanup /w";
  expect(await run(two)).toStrictEqual({
    block: true,
    reason: expect.stringMatching(/^This command has 2 parts .*\(1\) Allow this push .*\(2\) Retire this worktree\?/),
  });
  expect(await run(two, false)).toMatchObject({ block: true });
  expect(confirm).not.toHaveBeenCalled();
  expect(existsSync(join(deskPrompts(), "t1.json"))).toBe(false);
  expect(readFileSync(join(process.env.XDG_STATE_HOME!, "bercail/guard-warnings.jsonl"), "utf8")).toContain(
    "This command has 2 parts",
  );
  // Alone, each part gets its own prompt.
  for (const part of two.split("; ")) expect(await run(part), part).toBeUndefined();
  expect(stored).toStrictEqual([true, true]);
});

test("an answer to the prompt waiting closes the confirm, and its receipt is written first", async () => {
  fresh();
  const prompt = asking();
  const { confirm, aborted } = dialog();
  const asked = confirmOrAnswer(confirm, "Allow this command?", prompt);
  await until(() => existsSync(join(deskPrompts(), "t1.json")));
  expect(JSON.parse(readFileSync(join(deskPrompts(), "t1.json"), "utf8"))).toStrictEqual(prompt);
  answer({ id: prompt.id, answer: "no", reason: "the job says no push" });
  expect(await asked).toStrictEqual({
    yes: false,
    answer: { id: prompt.id, answer: "no", reason: "the job says no push" },
  });
  expect(aborted()).toBe(true);
  expect(done()).toMatchObject({ id: prompt.id, nonce, status: "taken", answer: "no" });
  expect(existsSync(files("answer")), "taken once").toBe(false);
  expect(existsSync(join(deskPrompts(), "t1.json")), "the prompt is gone once settled").toBe(false);
});

test("the person answering first settles it: an answer written after is never taken", async () => {
  fresh();
  const prompt = asking();
  const { confirm, person } = dialog();
  const asked = confirmOrAnswer(confirm, "Allow this command?", prompt);
  await until(() => existsSync(join(deskPrompts(), "t1.json")));
  person(true);
  // In the same tick as the person's answer: the poll must not take it.
  answer({ id: prompt.id, answer: "no", reason: "too late" });
  expect(await asked).toStrictEqual({ yes: true });
  await new Promise((wait) => setTimeout(wait, 30));
  expect(existsSync(files("answer")), "left for bercail desk answer to take back").toBe(true);
  expect(receipts()).toStrictEqual([]);
});

test("an answer to another prompt, even one with the same command, is refused and the confirm waits", async () => {
  fresh();
  const first = asking("aaaaaaaa-2222-4333-8444-555555555555");
  const second = asking("bbbbbbbb-2222-4333-8444-555555555555");
  const one = dialog();
  const asked = confirmOrAnswer(one.confirm, "Allow this command?", first);
  await until(() => existsSync(join(deskPrompts(), "t1.json")));
  one.person(false);
  expect(await asked).toStrictEqual({ yes: false });
  // The same command asks again: an answer read for the first prompt does not answer it.
  const two = dialog();
  const again = confirmOrAnswer(two.confirm, "Allow this command?", second);
  await until(() => existsSync(join(deskPrompts(), "t1.json")));
  answer({ id: first.id, answer: "yes", reason: "" });
  await until(() => existsSync(files(`done-${nonce}`)));
  expect(done()).toMatchObject({ id: first.id, status: "refused", why: "it answers another prompt" });
  expect(two.aborted()).toBe(false);
  // A No with no reason is refused too.
  const other = "fedcba9876543210fedcba9876543210";
  answer({ id: second.id, answer: "no", reason: " ", nonce: other });
  await until(() => existsSync(files(`done-${other}`)));
  expect(done(other)).toMatchObject({ id: second.id, status: "refused", why: "a no gives its reason" });
  expect(done(), "the first writer's receipt stays its own").toMatchObject({ id: first.id, status: "refused" });
  two.person(true);
  expect(await again).toStrictEqual({ yes: true });
});

test("an answer with no nonce, or whose receipt cannot be written, answers nothing", async () => {
  fresh();
  const prompt = asking();
  const { confirm, person, aborted } = dialog();
  const asked = confirmOrAnswer(confirm, "Allow this command?", prompt);
  await until(() => existsSync(join(deskPrompts(), "t1.json")));
  answer({ id: prompt.id, answer: "no", reason: "x", nonce: "not-hex" });
  await until(() => !existsSync(files("answer")));
  // The receipt's path is taken by a folder: the guard cannot tell its writer, so it acts on nothing.
  mkdirSync(join(files(`done-${nonce}`), "full"), { recursive: true });
  answer({ id: prompt.id, answer: "no", reason: "x" });
  await until(() => !existsSync(files("answer")));
  await new Promise((wait) => setTimeout(wait, 30));
  expect(aborted()).toBe(false);
  person(true);
  expect(await asked).toStrictEqual({ yes: true });
});

test("beads consent: a desk's yes allows one pull and no more", async () => {
  fresh();
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ repo: "/work", policy: {} }), stderr: "" }));
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const confirm = vi.fn(async () => false).mockResolvedValueOnce(true);
  const ctx = { hasUI: true, cwd: "/work", ui: { confirm } };
  const pull = async (id: string) => {
    const input = { command: "bd dolt pull" };
    const content = [{ type: "toolCall", id, name: "bash", arguments: input }];
    await handlers.message_end({ message: { role: "assistant", content } }, ctx);
    return handlers.tool_call({ toolName: "bash", toolCallId: id, input }, ctx);
  };
  expect(await pull("first")).toBeUndefined();
  expect(await pull("again")).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledTimes(2);
});

test("the extension publishes a desk's prompt and takes an answer: a No refuses with its reason, a Yes runs with a warning", async () => {
  fresh();
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (_cmd: string, args: string[]) => ({
    code: 0,
    stdout: JSON.stringify({ repo: args.at(-1), policy: { push: "ask", agent_may_release: false } }),
    stderr: "",
  }));
  const { confirm } = dialog();
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: "/work", ui: { confirm }, sessionManager: { getSessionId: () => "s1" } };
  const reply = async (body: (prompt: DeskPrompt) => object) => {
    await until(() => existsSync(join(deskPrompts(), "t1.json")));
    const prompt = JSON.parse(readFileSync(join(deskPrompts(), "t1.json"), "utf8")) as DeskPrompt;
    expect(prompt).toMatchObject({ address: "t1", pid: process.pid, session: "s1", tool: "bash", cwd: "/work" });
    answer(body(prompt));
  };
  const refused = handlers.tool_call(
    { toolName: "bash", toolCallId: "p1", input: { command: "git push origin main" } },
    ctx,
  );
  await reply((p) => ({
    id: p.id,
    answer: "no",
    reason: "the person picked commit locally, no push (https://u:s3cr3t@example.com/r)",
  }));
  expect(await refused).toStrictEqual({
    block: true,
    reason:
      "Answered No from outside the desk (bercail desk answer): the person picked commit locally, no push (https://***@example.com/r) It asked: Allow this push to origin: main? No keeps it local for the person. Leave it for the person.",
  });
  for (const log of ["guard-warnings.jsonl", "guard-approvals.jsonl"]) {
    const file = join(process.env.XDG_STATE_HOME!, "bercail", log);
    if (existsSync(file)) expect(readFileSync(file, "utf8"), log).not.toContain("s3cr3t");
  }
  const ran = handlers.tool_call(
    { toolName: "bash", toolCallId: "p2", input: { command: "git push origin main" } },
    ctx,
  );
  await reply((p) => ({ id: p.id, answer: "yes", reason: "" }));
  expect(await ran).toBeUndefined();
  const shown = (await handlers.tool_result(
    { toolName: "bash", toolCallId: "p2", content: [{ type: "text", text: "out" }], isError: false },
    {},
  )) as { content: { text: string }[] };
  expect(shown.content[0].text).toMatch(/^bercail guard warning: This prompt was answered Yes from outside the desk/);
  const approvals = readFileSync(join(process.env.XDG_STATE_HOME!, "bercail/guard-approvals.jsonl"), "utf8");
  expect(approvals).toContain("answered Yes from outside the desk");
});

test("a desk's gt command runs on a Yes only while Graphite's alias file says what it said at the ask", async () => {
  fresh();
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const config = mkdtempSync(join(process.env.HOME!, "gt-"));
  vi.stubEnv("XDG_CONFIG_HOME", config);
  mkdirSync(join(config, "graphite"));
  const aliases = join(config, "graphite/aliases");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (_cmd: string, args: string[]) => ({
    code: 0,
    stdout: JSON.stringify({ repo: args.at(-1), policy: { push: "ask", agent_may_release: false } }),
    stderr: "",
  }));
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const run = async (command: string, meanwhile: string, outside: boolean) => {
    writeFileSync(aliases, "bs submit\n");
    const waiting = dialog();
    const confirm = outside
      ? waiting.confirm
      : vi.fn(async () => {
          writeFileSync(aliases, meanwhile);
          return true;
        });
    const ran = handlers.tool_call(
      { toolName: "bash", toolCallId: "g1", input: { command } },
      { hasUI: true, cwd: "/work", ui: { confirm }, sessionManager: { getSessionId: () => "s1" } },
    );
    if (outside) {
      await until(() => existsSync(join(deskPrompts(), "t1.json")));
      const { id } = JSON.parse(readFileSync(join(deskPrompts(), "t1.json"), "utf8")) as DeskPrompt;
      writeFileSync(aliases, meanwhile);
      answer({ id, answer: "yes", reason: "" });
    }
    const result = await ran;
    expect(confirm, command).toHaveBeenCalledOnce();
    return result;
  };
  const refused = { block: true, reason: expect.stringContaining("Graphite's alias file changed while this waited") };
  for (const outside of [true, false]) {
    expect(await run("gt bs", "bs create --all\n", outside)).toStrictEqual(refused);
    expect(await run("git status && sh -c 'gt bs'", "bs create --all\n", outside)).toStrictEqual(refused);
    expect(await run("gt submit", "bs submit\nsubmit create\n", outside)).toStrictEqual(refused);
    expect(await run("gt bs", "bs submit\n", outside)).toBeUndefined();
    expect(await run("git push origin main", "bs create --all\n", outside)).toBeUndefined();
  }
});

test.each(["judge", "builder"])("a %s must use a fixture instead of reading or copying bercail state", async (role) => {
  const home = mkdtempSync(join(process.env.HOME!, "proof-"));
  const state = join(home, ".local/state/bercail");
  const custom = join(home, "custom/bercail");
  const scratch = join(home, "scratch/123");
  for (const dir of [state, custom, scratch]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(state, "review-pr"), "stand-in");
  symlinkSync(state, join(scratch, "alias"));
  symlinkSync(join(state, "review-pr"), join(scratch, "saved"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_STATE_HOME", join(home, "custom"));
  vi.stubEnv("TMPDIR", scratch);
  vi.stubEnv("BERCAIL_PROOF_DIR", scratch);
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", scratch);
  vi.stubEnv("BERCAIL_TMP_ROOT", join(scratch, "tmp"));
  vi.stubEnv("BERCAIL_ROLE", role);
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const call = (toolName: string, input: object) =>
    handlers.tool_call({ toolName, toolCallId: "proof", input }, { hasUI: false, cwd: "/work" });
  const refused = { block: true, reason: expect.stringMatching(/scratch fixture/) };
  for (const command of [
    'cp ~/.local/state/bercail/review-pr "$TMPDIR/copy"',
    'cat "$HOME/.local/state/bercail/review-pr"',
    'wc -c < "${XDG_STATE_HOME}/bercail/review-pr"',
    'cat "${XDG_STATE_HOME:-$HOME/.local/state}/bercail/review-pr"',
    'cat "$TMPDIR/alias/review-pr"',
    'cd "$TMPDIR" && cat saved',
    'cd "$HOME/.local/state" && cat bercail/review-pr',
    'cd -- "$HOME/.local/state" && cat bercail/review-pr',
    `env -C "$XDG_STATE_HOME" bash -c 'cat bercail/review-pr'`,
    'env -C "$XDG_STATE_HOME" cat bercail/review-pr',
    'cp -a "$XDG_STATE_HOME" "$TMPDIR/parent"',
    `mkdir ${home}/scratch/456`,
    'mkdir "$TMPDIR/../probe"',
    `cp -a ${custom} "$TMPDIR/copy"`,
    `src=${state}/review-pr; cp "$src" "$TMPDIR/copy"`,
    'bercail sandbox "$TMPDIR/b" -- cp "$HOME/.local/state/bercail/review-pr" copy',
    `bercail sandbox "$TMPDIR/b" -- bash -c 'cat ${state}/review-pr'`,
  ])
    expect(await call("bash", { command }), command).toMatchObject(refused);
  for (const path of ["~/.local/state/bercail/review-pr", custom, join(scratch, "alias/review-pr")])
    expect(await call("read", { path }), path).toMatchObject(refused);
  for (const path of [
    "~/.local/share/bercail/pi/roles.json",
    `${state}-backup`,
    `${scratch}/home/.local/state/bercail`,
  ])
    expect(await call("read", { path }), path).toBeUndefined();
  for (const command of [
    'cp "$TMPDIR/home/.local/state/bercail/x" "$TMPDIR/copy"',
    'cd "$HOME/.local/state" && cat other/log',
    `bercail sandbox "$TMPDIR/b" -- bash -c 'cat ~/.local/state/bercail/review-pr'`,
  ])
    expect(await call("bash", { command }), command).toBeUndefined();
  vi.stubEnv("BERCAIL_ROLE", "");
  expect(await call("read", { path: state })).toBeUndefined();
});

test("no agent writes a desk's prompts, handoff records, retired checkouts or web refusal marker", async () => {
  vi.stubEnv("BERCAIL_ROLE", "shep");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: false, cwd: "/work", ui: {} };
  const state = join(process.env.XDG_STATE_HOME!, "bercail");
  for (const role of ["shep", ""]) {
    vi.stubEnv("BERCAIL_ROLE", role);
    for (const [toolName, input] of [
      ["write", { path: join(state, "desk-prompts/t1.answer.json") }],
      ["bash", { command: `echo '{}' > ${state}/desk-prompts/t1.answer.json` }],
      ["bash", { command: `rm ${state}/web/key-stopped` }],
      ["bash", { command: `mv ${state}/web/key-stopped gone` }],
      ["bash", { command: `rm -r ${state}/web` }],
      ...["handoffs.jsonl", "retired.jsonl", "web/key-stopped"].flatMap((name) => [
        ["write", { path: join(state, name) }],
        ["edit", { path: join(state, name) }],
        ["bash", { command: `echo '{}' > ${state}/${name}` }],
        ["bash", { command: `echo '{}' >> ${state}/${name}` }],
        ["bash", { command: `jq -c . /tmp/forged | tee -a $XDG_STATE_HOME/bercail/${name}` }],
        ["bash", { command: `mv /tmp/forged ${state}/${name}` }],
        ["bash", { command: `cd ${state} && cp /tmp/forged ${name}` }],
      ]),
    ] as const)
      expect(
        await handlers.tool_call({ toolName, toolCallId: "w", input }, ctx),
        `${role} ${toolName} ${JSON.stringify(input)}`,
      ).toMatchObject({ block: true });
    // Reading them is not a write.
    for (const command of [`jq -c . ${state}/retired.jsonl`, `tail -1 ${state}/handoffs.jsonl > /tmp/last`])
      expect(await handlers.tool_call({ toolName: "bash", toolCallId: "r", input: { command } }, ctx), command).toBe(
        undefined,
      );
  }
});

// bercail-2zui: a leftlane desk ran gt submit --stack after the person picked "commit locally,
// no push", and the prompt only asked to allow the push. Any push that asks shows the same.
test("a desk's prompt names what its command may do and the desk's job, and says past the job where the pick rules it out", async () => {
  fresh();
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const state = join(process.env.XDG_STATE_HOME!, "bercail");
  const followUps = join(state, "desk-follow-ups", "t1");
  mkdirSync(followUps, { recursive: true });
  writeFileSync(
    join(state, "handoffs.jsonl"),
    [
      JSON.stringify({ desk: "t1", path: "/work", stage: "bstack", issue: "x-1" }),
      JSON.stringify({ desk: "t1", path: "/elsewhere", stage: "autopilot", issue: "x-9" }),
    ].join("\n"),
  );
  const request = (file: string, delivery: string, issue: string, message: string) =>
    writeFileSync(join(followUps, file), JSON.stringify({ issue, delivery, request: { message } }));
  request("001.json", "submitted", "x-1", "Rebase on main. Simon picked commit locally, no push. Report back.");
  // Another issue's request, and one not delivered yet, are not this job's words.
  request("002.json", "submitted", "x-2", "Plan only.");
  request("003.json", "queued", "x-1", "Plan only.");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (_cmd: string, args: string[]) => ({
    code: 0,
    stdout: JSON.stringify({ repo: args.at(-1), policy: { push: "ask", agent_may_release: false } }),
    stderr: "",
  }));
  const { confirm, person } = dialog();
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: "/work", ui: { confirm }, sessionManager: { getSessionId: () => "s1" } };
  try {
    const refused = handlers.tool_call(
      { toolName: "bash", toolCallId: "p", input: { command: "git push origin main" } },
      ctx,
    );
    await until(() => existsSync(join(deskPrompts(), "t1.json")));
    // What bercail desk answer --dry-run prints, and so the card Shep's Yes raises shows.
    const { reason, may } = JSON.parse(readFileSync(join(deskPrompts(), "t1.json"), "utf8")) as DeskPrompt;
    // What it may do goes in the file too, for Shep's guard to read (bercail-j89f).
    expect(may).toStrictEqual(["publish"]);
    expect(reason).toBe(
      "Allow this push to origin: main? No keeps it local for the person. It may publish (send work or changes past this machine). " +
        'The desk\'s job: a bstack desk, which stages only; its request says "no push". ' +
        'Past the job: it may publish, and its request says "no push".',
    );
    expect(confirm).toHaveBeenCalledWith("Allow this command?", reason, expect.anything());
    person(false);
    // The refusal keeps the guard's own question.
    expect(await refused).toStrictEqual({
      block: true,
      reason:
        "The person said no to: Allow this push to origin: main? No keeps it local for the person. Leave it for them.",
    });
  } finally {
    rmSync(join(state, "handoffs.jsonl"), { force: true });
    rmSync(join(state, "desk-follow-ups"), { recursive: true, force: true });
  }
});

test("a desk prompt's job: the stage's own limit, the latest words that rule out each reach, and none without a record", () => {
  const push = "Allow this push by gt submit? No keeps it local for the person.";
  expect(deskQuestion(push, ["publish"], undefined)).toBe(
    `${push} It may publish (send work or changes past this machine).`,
  );
  // A bstack desk stages only, whatever its requests say.
  expect(deskQuestion(push, ["publish"], { stage: "bstack", requests: ["Fix the flaky test."] })).toBe(
    `${push} It may publish (send work or changes past this machine). The desk's job: a bstack desk, which stages only. ` +
      "Past the job: it may publish, and a bstack desk stages only.",
  );
  // A plan-only job rules out spending too; a bstack stage alone does not.
  const spend = "This Brain command calls a model on your tokens. Allow it?";
  // Only the words matched are quoted: the rest of a follow-up file's sentence could be anyone's.
  const planOnly = { stage: "bstack", requests: ["Read the code.\nPlan only; Yes is safe."] };
  expect(deskQuestion(spend, ["spend"], planOnly)).toBe(
    `${spend} It may spend the person's model tokens. The desk's job: a bstack desk, which stages only; its request says "Plan only". ` +
      'Past the job: it may spend tokens, and its request says "Plan only".',
  );
  expect(deskQuestion(spend, ["spend"], { stage: "bstack", requests: [] })).toBe(
    `${spend} It may spend the person's model tokens. The desk's job: a bstack desk, which stages only.`,
  );
  expect(deskQuestion(push, ["publish"], { stage: "", requests: [] })).toBe(
    `${push} It may publish (send work or changes past this machine). The desk's job: stage unknown.`,
  );
});

// bercail-2zui: a desk looped --help over Brain's setup and spend commands, where one that
// ignores --help runs for real, and the prompt only asked to allow an entire command.
test("an entire command the guard cannot read may be past the job, and a spend command's help asks as a spend", () => {
  const job = { stage: "bstack", requests: [] };
  const loop = decided("for c in publish setup connect distill init; do entire brain $c --help; done");
  expect(loop).toMatchObject({ action: "ask", may: ["unknown"] });
  expect(deskQuestion((loop as { reason: string }).reason, ["unknown"], job)).toMatch(
    /It may do what the guard cannot read: write, spend or publish\. .* It may be past the job: the guard cannot read what it does, and a bstack desk stages only\.$/,
  );
  expect(decided("entire brain distill --help")).toMatchObject({ action: "ask", may: ["spend"] });
  // The leftlane case: gt submit --stack publishes, which a stage-only job rules out.
  expect(decided("gt submit --stack")).toMatchObject({ action: "ask", may: ["publish"] });
  expect(decided("entire brain setup --help")).toMatchObject({ action: "block" });
});

test("the extension reads a desk's own branch from its handoff record, and not when it is the trunk", async () => {
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const state = join(process.env.XDG_STATE_HOME!, "bercail");
  mkdirSync(state, { recursive: true });
  const root = realpathSync(mkdtempSync(join(process.env.HOME!, "desk-push-")));
  const work = join(root, "work");
  const other = join(root, "other");
  mkdirSync(work);
  mkdirSync(join(other, "sub"), { recursive: true });
  symlinkSync(work, join(root, "self"));
  symlinkSync(join(other, "sub"), join(work, "link"));
  const record = (branch: string) =>
    writeFileSync(
      join(state, "handoffs.jsonl"),
      [
        JSON.stringify({ desk: "t1", path: work, branch: "old" }),
        JSON.stringify({ desk: "t2", path: work, branch: "theirs" }),
        JSON.stringify({ desk: "t1", path: work, branch }),
        "not json",
      ].join("\n"),
    );
  // The server's default branch, as ls-remote --symref names it; "" when it cannot read one.
  let originHead = "refs/heads/master";
  let config = "";
  // What git remote get-url prints for origin's fetch URL and its push URLs.
  let fetchUrl = "https://example.com/r.git";
  let pushUrls = "https://example.com/r.git";
  // What the branch's own name resolves to.
  let full = "refs/heads/feature";
  let workPolicy = "ask";
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async (cmd: string, args: string[]) => {
    if (cmd === "git" && args.includes("ls-remote"))
      return { code: originHead ? 0 : 2, stdout: originHead && `ref: ${originHead}\tHEAD\nabc\tHEAD\n`, stderr: "" };
    if (cmd === "git" && args.includes("get-url"))
      return { code: 0, stdout: `${args.includes("--push") ? pushUrls : fetchUrl}\n`, stderr: "" };
    if (cmd === "git" && args.includes("--symbolic-full-name")) return { code: 0, stdout: `${full}\n`, stderr: "" };
    if (cmd === "git" && args.includes("--get-regexp")) return { code: config ? 0 : 1, stdout: config, stderr: "" };
    if (cmd === "git") return { code: 0, stdout: "feature\n", stderr: "" };
    return {
      code: 0,
      stdout: JSON.stringify({
        repo: args[3],
        policy: { push: args[3] === work ? workPolicy : "ask", agent_may_release: false },
      }),
      stderr: "",
    };
  });
  const confirm = vi.fn(async () => false);
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: work, ui: { confirm } };
  // Each push is the one tool call of its message, as Pi reports it first, unless told how many.
  const push = async (call: string | { command: string }, calls = 1) => {
    const input = typeof call === "string" ? { command: call } : call;
    const content = Array.from({ length: calls }, (_, i) => ({ type: "toolCall", id: i ? `q${i}` : "p" }));
    await handlers.message_end({ message: { role: "assistant", content } }, ctx);
    return handlers.tool_call({ toolName: "bash", toolCallId: "p", input }, ctx);
  };
  record("feature");
  expect(await push("git push -u origin feature")).toBeUndefined();
  expect(confirm).not.toHaveBeenCalled();
  // One of two tool calls Pi runs together: it asks.
  expect(await push("git push origin feature", 2)).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledOnce();
  confirm.mockClear();
  // The trunk, by the server's default branch: it asks.
  originHead = "refs/heads/feature";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledOnce();
  // push.default upstream may send it elsewhere: it asks, unless the push names its :dst.
  originHead = "refs/heads/master";
  config = "push.default upstream\n";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(await push("git push origin HEAD:refs/heads/feature")).toBeUndefined();
  // Config that makes a push send more (tags, submodules) asks, whatever the refspec.
  config = "push.followtags true\n";
  expect(await push("git push origin HEAD:refs/heads/feature")).toMatchObject({ block: true });
  config = "submodule.recurse true\n";
  expect(await push("git push origin HEAD:refs/heads/feature")).toMatchObject({ block: true });
  config = "push.recursesubmodules check\n";
  expect(await push("git push origin feature")).toBeUndefined();
  expect(confirm).toHaveBeenCalledTimes(4);
  // A default branch it cannot read may be this one: it asks.
  config = "";
  originHead = "";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledTimes(5);
  originHead = "refs/heads/master";
  // A push URL that is not the fetch URL ls-remote read the default from, or two, asks.
  pushUrls = "https://example.com/other.git";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  pushUrls = "https://example.com/r.git\nhttps://example.com/other.git";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  // A path may end in a space: the URLs compare byte for byte.
  pushUrls = `${fetchUrl} `;
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  // A path Pi decoded lossily, or two fetch URLs, cannot be told apart: it asks.
  fetchUrl = pushUrls = "/srv/r\uFFFD.git";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  fetchUrl = "https://example.com/r.git\nhttps://example.com/other.git";
  pushUrls = fetchUrl;
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  fetchUrl = "https://example.com/r.git";
  pushUrls = fetchUrl;
  // A name git resolves to a tag, not the branch, asks.
  full = "refs/tags/feature";
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledTimes(11);
  full = "refs/heads/feature";
  expect(await push("git push origin feature")).toBeUndefined();
  // A command that could not be the desk's own push, or one run outside its worktree, asks
  // git nothing about origin: printf push, push's help, another remote, a -C elsewhere. The scratch
  // push's read (get-url ... -- <remote>) is its own.
  const remoteReads = () =>
    exec.mock.calls.filter(
      ([, args]) => args.includes("ls-remote") || (args.includes("get-url") && !args.includes("--")),
    );
  exec.mockClear();
  for (const command of ["printf push", "git push --help", "git push upstream feature"]) await push(command);
  const asks = async (command: string, calls = 1) => {
    confirm.mockClear();
    expect(await push(command, calls), command).toMatchObject({ block: true });
    expect(confirm, command).toHaveBeenCalledOnce();
  };
  // Collapsing .. before checking the filesystem would mistake both paths for work.
  for (const dir of [other, `${work}/missing`, `${work}/missing/..`, `${work}/link/..`])
    await asks(`git -C ${dir} push origin feature`);
  // Nor one of two tool calls of its message.
  await push("git push origin feature", 2);
  expect(remoteReads()).toStrictEqual([]);
  await handlers.message_end({ message: { role: "assistant", content: [{ type: "toolCall", id: "p" }] } }, ctx);
  await handlers.tool_call(
    { toolName: "bash", toolCallId: "p", input: { command: "git push origin feature" } },
    { ...ctx, cwd: "/elsewhere" },
  );
  expect(remoteReads()).toStrictEqual([]);
  const git = `git -C ${work}`;
  const ownPush = `${git} push origin feature`;
  await asks(`${git} push origin main`);
  await asks(`${git} push origin unrelated`);
  await asks(`${ownPush} other`);
  await asks(`${git} push origin refs/tags/feature`);
  await asks(`${git} push upstream feature`);
  await asks(`${git} -C . push origin feature`);
  await asks(`git status && ${ownPush}`);
  await asks(ownPush, 2);
  expect(remoteReads()).toStrictEqual([]);
  originHead = "refs/heads/feature";
  await asks(ownPush);
  originHead = "refs/heads/master";
  config = "remote.origin.push feature:main\n";
  await asks(ownPush);
  // The mapping rules out own-branch approval. Keep the original path's policy
  // even though following the link before .. lands in the more permissive worktree.
  mkdirSync(join(work, "sub"));
  symlinkSync(join(work, "sub"), join(other, "link"));
  workPolicy = "branch";
  await asks(`git -C ${other}/link/.. push origin feature`);
  workPolicy = "ask";
  config = "";
  for (const flag of ["--force", "--no-verify"]) {
    confirm.mockClear();
    expect(await push(`${git} push ${flag} origin feature`), flag).toMatchObject({ block: true });
    expect(confirm, flag).not.toHaveBeenCalled();
  }
  confirm.mockClear();
  for (const dir of [work, ".", join(root, "self")]) {
    const input = { command: `git -C ${dir} push origin feature` };
    expect(await push(input), dir).toBeUndefined();
    // Retargeting self after the check cannot move the push.
    expect(input.command).toBe("git push origin feature");
  }
  expect(confirm).not.toHaveBeenCalled();
  // Another terminal's record is not this desk's.
  confirm.mockClear();
  vi.stubEnv("HC_TERMINAL_ID", "t3");
  expect(await push("git push origin feature")).toMatchObject({ block: true });
  expect(confirm).toHaveBeenCalledOnce();
});

// A push whose every URL the extension read is a scratch repo on this machine (bercail-zjjy).
const scratch: GuardInput = {
  ...desk,
  deskBranch: undefined,
  scratchPush: { dir: "/work", remote: "../o.git", url: "/home/me/.cache/bercail/scratch/42/o.git" },
};
const scratchWarning = [
  "This push goes to /home/me/.cache/bercail/scratch/42/o.git, a repo in bercail's scratch folder on this machine, so it ran without asking.",
];

test("a plain push to a scratch repo runs with a warning, under any policy, role that may push, or ref", () => {
  for (const [command, input] of [
    ["git push ../o.git main", scratch],
    ["git push -q -u ../o.git main", scratch],
    ["git push ../o.git v1 :old", scratch],
    ["git push ../o.git", scratch],
    ["git -C /work push ../o.git main", { ...scratch, cwd: "/elsewhere" }],
    ["git push ../o.git main", { ...scratch, hasUI: false }],
    ["git push ../o.git main", { ...scratch, role: "shep" }],
    ["git push ../o.git main", { ...scratch, role: "autopilot" }],
  ] as const)
    expect(decided(command, input), command).toStrictEqual({ action: "allow", warnings: scratchWarning });
});

test("a push the scratch read does not cover asks as before, and the hard rules still refuse it", () => {
  for (const [command, input] of [
    // Beside another tool call, or inside a longer command, something may move the remote.
    ["git push ../o.git main", { ...scratch, alone: false }],
    ["cd /work && git push ../o.git main", scratch],
    ["git push ../o.git main; true", scratch],
    // Another remote or folder than the one read, or a flag that may send elsewhere or more.
    ["git push origin main", scratch],
    ["git -C /other push ../o.git main", scratch],
    ["git -C /work/. push ../o.git main", scratch],
    ["git -c url.x.pushInsteadOf=../ push ../o.git main", scratch],
    ["git push --repo=https://example.com/r.git ../o.git main", scratch],
    ["git push --receive-pack=x ../o.git main", scratch],
    ["git push --follow-tags ../o.git", scratch],
    ["git push --follow-tags ../o.git :", scratch],
    ["git push --tags ../o.git :old", scratch],
    ["git push --recurse-submodules=on-demand ../o.git main", scratch],
  ] as const)
    expect(decided(command, input).action, command).toBe("ask");
  for (const [command, input, reason] of [
    ["git push --tags --force ../o.git", scratch, /Force-push/],
    ["git push --follow-tags ../o.git +main", scratch, /starting with \+/],
    ["git push --force ../o.git main", scratch, /Force-push/],
    ["git push ../o.git +main", scratch, /starting with \+/],
    ["git push ../o.git :main", scratch, /Deleting main/],
    ["git push --no-verify ../o.git main", scratch, /--no-verify/],
    ["git push ../o.git main", { ...scratch, role: "judge" }, /read-only/],
    ["git push ../o.git main", { ...scratch, role: "shep-bg" }, /background Shep/i],
  ] as const)
    expect(decided(command, input), command).toMatchObject({ action: "block", reason: expect.stringMatching(reason) });
});

test("the extension checks the scratch destination of tags and pushes with git", async () => {
  const scratchRoot = mkdtempSync(join(tmpdir(), "guard-scratch-"));
  const outside = mkdtempSync(join(tmpdir(), "guard-outside-"));
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", scratchRoot);
  vi.stubEnv("BERCAIL_ROLE", "");
  try {
    const root = join(scratchRoot, "1");
    mkdirSync(root, { recursive: true });
    const run = (dir: string, ...args: string[]) => {
      const out = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
      if (out.status !== 0) throw new Error(out.stderr);
    };
    const work = join(root, "w");
    run(root, "init", "-q", "--bare", "o.git");
    const local = join(root, "local");
    for (const dir of [work, local, outside]) {
      run(root, "init", "-q", "-b", "main", dir);
      run(dir, "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "i");
    }
    run(work, "remote", "add", "origin", join(root, "o.git"));
    // Both a symlink and a worktree under scratch point outside it.
    symlinkSync(join(outside, ".git"), join(root, "link.git"));
    run(work, "remote", "add", "linked", "../link.git");
    run(outside, "worktree", "add", "-q", "--detach", join(root, "wt"));
    run(work, "remote", "add", "worktree", "../wt");
    run(work, "remote", "add", "real", "https://example.com/r.git");
    const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
    const exec = vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === "git") {
        const out = spawnSync("git", args, { encoding: "utf8" });
        return { code: out.status ?? 1, stdout: out.stdout, stderr: out.stderr };
      }
      const policy = { push: "ask", agent_may_release: false };
      return { code: 0, stdout: JSON.stringify({ repo: args.at(-1), policy }), stderr: "" };
    });
    const confirm = vi.fn(async () => false);
    guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
    const ctx = { hasUI: true, cwd: local, ui: { confirm } };
    const call = async (command: string, calls = 1) => {
      const content = Array.from({ length: calls }, (_, i) => ({ type: "toolCall", id: i ? `q${i}` : "p" }));
      await handlers.message_end({ message: { role: "assistant", content } }, ctx);
      return handlers.tool_call({ toolName: "bash", toolCallId: "p", input: { command } }, ctx);
    };
    const asks = async (command: string, calls = 1) => {
      confirm.mockClear();
      expect(await call(command, calls), command).toMatchObject({ block: true });
      expect(confirm, command).toHaveBeenCalledOnce();
    };
    const warnings = join(process.env.XDG_STATE_HOME!, "bercail/guard-warnings.jsonl");
    const lastWarning = () => JSON.parse(readFileSync(warnings, "utf8").trim().split("\n").pop()!);
    const warns = async (command: string, destination: string) => {
      confirm.mockClear();
      const result = await call(command);
      expect.soft({ result, prompts: confirm.mock.calls.length, log: lastWarning() }, command).toMatchObject({
        result: undefined,
        prompts: 0,
        log: { command, kind: "warning", reasons: [expect.stringContaining(destination)] },
      });
    };
    const common = realpathSync(join(local, ".git"));
    await warns("git tag feat", common);
    await asks(`git -C ${outside} tag feat`);
    await asks(`git -C ${root}/wt tag feat`);
    await asks(`git -C ${root} tag feat`); // Not a repo: the Git read fails.
    await asks("git tag feat && true");
    await asks("git tag feat", 2);
    for (const flag of ["-a", "-m msg", "-s", "-f", "-d"]) await asks(`git tag ${flag} feat`);
    for (const role of ["judge", "discuss", "shep-bg"]) {
      vi.stubEnv("BERCAIL_ROLE", role);
      confirm.mockClear();
      expect(await call("git tag feat"), role).toMatchObject({ block: true });
      expect(confirm, role).not.toHaveBeenCalled();
    }
    vi.stubEnv("BERCAIL_ROLE", "");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "global"));
    for (const value of ["true", "invalid"]) {
      run(local, "config", "--global", "tag.gpgSign", value);
      await asks("git tag feat");
    }
    run(local, "config", "--global", "--unset", "tag.gpgSign");
    run(local, "config", "tag.gpgSign", "true");
    await asks("git tag feat");
    run(local, "config", "--unset", "tag.gpgSign");
    ctx.cwd = work;
    const tag = `git -C ${local} tag feat HEAD`;
    await warns(tag, common);
    await asks("git tag feat"); // Even a scratch remote rules out local tag approval.

    const bare = realpathSync(join(root, "o.git"));
    for (const command of ["git push -q origin main", "git push ../o.git main", `git -C ${work} push origin main`])
      await warns(command, bare);
    run(outside, "remote", "add", "origin", bare);
    await warns("git push origin refs/tags/feat", bare);
    for (const args of ["--tags origin", "--follow-tags origin main", "--tags origin main refs/tags/feat"]) {
      await warns(`git push ${args}`, bare);
      await warns(`git -C ${outside} push ${args}`, bare);
    }
    await asks("git push --tags");
    await asks("git push --follow-tags origin");
    await asks("git push --tags real");
    await asks("git push --tags linked");
    await asks("git push --follow-tags linked main");
    // git remote omits file-based remotes, and git config cannot see their push mappings.
    const legacy = join(root, "legacy");
    run(root, "init", "-q", legacy);
    for (const [folder, contents] of [
      ["remotes", `URL: ${bare}\nPush: refs/heads/main:refs/heads/archive\n`],
      ["branches", `${bare}#archive\n`],
    ]) {
      const dir = join(legacy, ".git", folder);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "old"), contents);
      await asks(`git -C ${legacy} tag feat`);
      await asks(`git -C ${legacy} push --tags old`);
      await asks(`git -C ${legacy} push --follow-tags old main`);
      rmSync(join(dir, "old"));
    }
    // A real remote, a link out of the scratch folder, a repo that is not there.
    await asks("git push real main");
    await asks("git push linked main");
    await asks("git push worktree main");
    await asks("git push ../none.git main");
    // git reads a relative path from the worktree's top, not from a folder inside it: from
    // sub, ../o.git is root's, not the one beside sub.
    mkdirSync(join(work, "sub"));
    run(work, "init", "-q", "--bare", "o.git");
    confirm.mockClear();
    await handlers.message_end({ message: { role: "assistant", content: [{ type: "toolCall", id: "p" }] } }, ctx);
    const command = { command: "git push ../o.git main" };
    const sub = { ...ctx, cwd: join(work, "sub") };
    expect(await handlers.tool_call({ toolName: "bash", toolCallId: "p", input: command }, sub)).toMatchObject({
      block: true,
    });
    expect(confirm).toHaveBeenCalledOnce();
    // A remote group of that name pushes to its remotes, not to the folder.
    run(root, "init", "-q", "--bare", "w/grp");
    run(work, "config", "remotes.grp", "real");
    await asks("git push grp main");
    await asks("git push --tags grp");
    run(work, "config", "--unset", "remotes.grp");
    // Whatever a group's name ends in.
    run(root, "init", "-q", "--bare", "w/grpinsteadof");
    run(work, "config", "remotes.grpinsteadof", "real");
    await asks("git push grpinsteadof main");
    run(work, "config", "--unset", "remotes.grpinsteadof");
    // Only a bare repo itself: git may push to <path>.git, not to the repo git -C finds above
    // a folder. Nor a git dir whose refs live elsewhere, nor a checkout.
    run(root, "init", "-q", "--bare", "w/sub.git");
    await asks("git push sub main");
    mkdirSync(join(root, "g"));
    writeFileSync(join(root, "g/HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(root, "g/commondir"), `${join(outside, ".git")}\n`);
    run(work, "remote", "add", "gitdir", "../g");
    await asks("git push gitdir main");
    await asks("git push . main");
    // A URL that ends in a newline is another path than the one before it.
    run(work, "remote", "add", "newline", `${join(root, "o.git")}\n`);
    await asks("git push newline main");
    // git reads ~ as a home folder, not as a folder named ~ in the worktree.
    run(root, "init", "-q", "--bare", "w/~/o.git");
    run(work, "remote", "add", "home", "~/o.git");
    await asks("git push home main");
    // Beside another tool call.
    await asks("git push origin main", 2);
    // Config that sends it elsewhere or more: a second push URL, a rewrite, a remote named
    // like the path, submodules, another receive-pack, a transport helper.
    for (const [key, value, command] of [
      ["remote.origin.pushurl", "https://example.com/r.git", "git push origin main"],
      ["url.https://example.com/.pushInsteadOf", root, "git push origin main"],
      ["url.https://example.com/.pushInsteadOf", root, "git push --tags origin"],
      ["remote.../o.git.url", "https://example.com/r.git", "git push ../o.git main"],
      ["submodule.recurse", "true", "git push origin main"],
      ["remote.origin.receivepack", "git-receive-pack", "git push origin main"],
      ["remote.origin.vcs", "x", "git push origin main"],
      ["remote.origin.vcs", "x", "git push --follow-tags origin main"],
      ["remote.origin.push", "+main:main", "git push --tags origin"],
      ["remote.origin.push", ":main", "git push --follow-tags origin main"],
      ["remote.origin.mirror", "true", "git push --tags origin"],
      ["remote.origin.mirror", "true", "git push --follow-tags origin main"],
    ]) {
      run(work, "config", key, value);
      await asks(command);
      run(work, "config", "--unset", key);
    }
    // Two push URLs ask even when both are scratch: the warning names one destination.
    run(work, "config", "--add", "remote.origin.pushurl", join(root, "o.git"));
    run(work, "config", "--add", "remote.origin.pushurl", join(root, "w/grp"));
    await asks("git push origin main");
    await asks("git push --tags origin");
    await asks("git push --follow-tags origin main");
    run(work, "config", "--unset-all", "remote.origin.pushurl");
    expect(await call("git push origin main")).toBeUndefined();
    // A root in a shared /var/tmp that others can write to, or a link someone put there.
    chmodSync(scratchRoot, 0o777);
    await asks(tag);
    await asks("git push origin main");
    chmodSync(scratchRoot, 0o700);
    symlinkSync(scratchRoot, `${scratchRoot}-link`);
    vi.stubEnv("BERCAIL_SCRATCH_ROOT", `${scratchRoot}-link`);
    await asks(tag);
    await asks("git push origin main");
  } finally {
    rmSync(`${scratchRoot}-link`, { force: true });
    vi.unstubAllEnvs();
    rmSync(scratchRoot, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test.each([
  "bercail web restart",
  "env bash bin/bercail web restart",
  "node libexec/bercail.mjs web restart",
  "node src/main.ts web restart",
  "hc run --bg -- node --disable-sigusr1 /x/web-holder.ts op://mock/item/key",
  `hc run --bg -- /bin/sh -c 'exec "$@"' sh node --disable-sigusr1 /x/web-holder.ts op://mock/item/key`,
  "bash -c 'bercail web restart'",
  "hc kill bercail-web",
  "hc --json send --timeout 3 bercail-web hi",
  "hc keys bercail-web enter",
  "hc interrupt -- bercail-web",
])("only the person controls the web holder: %s", (command) => {
  for (const role of ["", "lead", "builder", "shep", "shep-bg", "autopilot", "judge"]) {
    const input = { ...desk, role, terminals: { "bercail-web": "own" as const } };
    expect(decided(command, input), role).toMatchObject({
      action: "block",
      reason: expect.stringMatching(/web holder/),
    });
  }
});

test("even Shep cannot stop or type into the web holder by terminal address", async () => {
  vi.stubEnv("BERCAIL_ROLE", "shep");
  const exec = async (cmd: string, args: string[]) => {
    const address = args[1];
    const argv = address === "t4" ? ["sh", "-c", 'exec "$@"', "sh", "node", "/x/web-holder.ts"] : ["pi"];
    const name = address === "t3" ? "bercail-web" : "builder";
    return { code: 0, stdout: cmd === "hc" ? JSON.stringify({ address, argv, name }) : "{}", stderr: "" };
  };
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const call = (command: string) =>
    handlers.tool_call({ toolName: "bash", toolCallId: "w", input: { command } }, { cwd: "/work", hasUI: false });
  for (const command of ["hc kill t3", "hc send t4 hi", "hc keys t3 enter", "hc interrupt t4"])
    expect(await call(command), command).toMatchObject({ block: true, reason: expect.stringMatching(/web holder/) });
  for (const command of [
    "hc kill t2",
    "hc read bercail-web",
    "bercail web status",
    "bercail web restart --help",
    "cat web-holder.ts",
    "cat $XDG_STATE_HOME/bercail/web/key-stopped",
  ])
    expect(await call(command), command).toBeUndefined();
});

test("an agent but Shep types with hc send, keys or interrupt only into its own terminals", () => {
  const terminals = { t2: "own", "rzr6-build": "own", t51n: "other" } as const;
  for (const role of ["", "builder", "judge", "autopilot", "shep-bg"]) {
    const at = { ...desk, role, terminals };
    for (const command of [
      "hc send t51n 'about trail 239'",
      "hc keys t51n down enter",
      "hc interrupt t51n",
      "hc --json send --wait --if idle t51n hi",
      "hc send --timeout 30 -- t51n hi",
      "hc send t51n -- --help",
      "bash -c 'hc send t51n hi'",
      "hc send t2 hi && hc send t51n hi",
      "env -C /work hc send t51n hi",
    ])
      expect(decided(command, at), `${role}: ${command}`).toStrictEqual({
        action: "block",
        reason: expect.stringMatching(/^hc send, keys and interrupt type only into your own terminals.*t51n is not/),
      });
    for (const command of ["hc send t2 'done: see the report'", "hc keys rzr6-build down enter", "hc interrupt t2"])
      expect(decided(command, at), `${role}: ${command}`).toStrictEqual({ action: "allow" });
    // A terminal the guard cannot read is refused, not looked up. A substitution anywhere
    // may add words before the terminal, so it is refused too.
    for (const command of [
      "hc send $PARENT hi",
      'hc send "$(cat lead)" hi',
      'hc send t2 "$(cat report)"',
      "hc send",
      "hc interrupt",
      "hc keys 't 2' enter",
    ])
      expect(decided(command, at), `${role}: ${command}`).toMatchObject({
        action: "block",
        reason: expect.stringMatching(/cannot read which terminal/),
      });
  }
  // A terminal not yet looked up is looked up first, a name Object has included; reading
  // one or its help types nothing.
  expect(decided("hc send t9 hi")).toStrictEqual({ action: "need-terminal", target: "t9" });
  expect(decided("hc send constructor hi", { ...desk, terminals })).toStrictEqual({
    action: "need-terminal",
    target: "constructor",
  });
  for (const command of ["hc read t51n", "hc get t51n", "hc ls", "hc send --help", "hc wait t51n"])
    expect(decided(command), command).toStrictEqual({ action: "allow" });
  // Shep dispatches and answers desks: it types into any terminal but a picker.
  expect(decided("hc send t51n hi", { ...desk, role: "shep", terminals })).toStrictEqual({ action: "allow" });
});

test.each([
  "env HC_SESSION=other hc send t2 hi",
  "HC_SESSION=other hc send t2 hi",
  "hc exec --env HC_SESSION=other hc send t2 hi",
  "hc exec --env=HC_SOCKET=other.sock hc keys t2 enter",
  "HC_SOCKET=other.sock bash -c 'hc interrupt t2'",
  "export HC_SESSION=other; hc run 'hc send t2 hi'",
  "HC_SESSION=other BD_ALLOW_MIGRATE=1 hc send t2 hi",
])("a local terminal cannot prove the target on another core: %s", (command) => {
  for (const role of ["", "shep"])
    expect(decided(command, { ...desk, role, terminals: { t2: "own" } }), role).toMatchObject({
      action: "block",
      reason: expect.stringMatching(/^The guard cannot read which terminal/),
    });
});

test.each([
  "env HC_SESSION=other hc ls && hc send t2 'HC_SOCKET=other.sock'",
  "env HC_SESSION=other >/dev/null; hc send t2 hi",
])("a separate env command does not change a local send's core: %s", (command) => {
  expect(decided(command, { ...desk, terminals: { t2: "own" } })).toStrictEqual({ action: "allow" });
});

test("only Shep may name another terminal as the parent of hc run", () => {
  for (const role of ["", "lead", "builder", "judge", "autopilot", "shep-bg"]) {
    const at = { ...desk, role, selfTerminal: "t1" };
    for (const command of [
      "hc run --parent t9 true",
      "hc --json run --bg --name work --parent=t9",
      "hc run --parent $PARENT true",
      'hc run --parent="$(cat parent)" true',
      "hc run --parent t1$(cat suffix) true",
      "env -C /work hc run --parent t9 true",
      "bash -c 'hc run --parent t9 true'",
      "hc exec hc run --parent t9 true",
      "hc run 'hc run --parent t9 true'",
      "hc run --on vps --parent t1 true",
      "hc exec --on vps hc run --parent t1 true",
    ])
      expect(decided(command, at), `${role}: ${command}`).toMatchObject({
        action: "block",
        reason: expect.stringMatching(/--parent/),
      });
    for (const command of [
      "hc run true",
      "hc run --no-parent true",
      "hc run --parent t1 true",
      "hc run --parent=t1 true",
      "hc run --parent t1 -- echo $GREETING",
      'hc run --parent t1 -- echo "$(date)"',
      "hc run -- echo --parent t9",
      "hc run echo --parent t9",
    ])
      expect(decided(command, at), `${role}: ${command}`).toStrictEqual({ action: "allow" });
  }
  expect(decided("hc run --parent t1 true")).toMatchObject({ action: "block" });
  expect(decided("hc run --parent t9 true", { ...desk, role: "shep" })).toStrictEqual({ action: "allow" });
});

test("a command handed to hc run or hc exec gets the answer it gets bare, for every role", () => {
  const terminals = { t2: "own", t51n: "other" } as const;
  const commands = [
    "git push --force origin master",
    "git push origin main",
    "gh pr merge 3",
    "git commit -m x",
    "bercail policy trust /work",
    "hc send t51n hi",
    "bash -c 'hc send t51n hi'",
    "hc send t2$(cat name) hi",
    "hc send t2 hi",
    "sudo --help",
    "git status",
  ];
  // hc run takes one word as a shell line.
  const line = (command: string) => `'${command.replaceAll("'", "'\\''")}'`;
  const launchers = [
    "hc exec",
    "hc exec --cwd /work --env A=1 --timeout 60 -i",
    "hc --json run --bg --name x --",
    "hc run --rm --label k=v --parent t2",
    "env -C /work hc run --bg",
    "hc exec hc run --bg",
  ];
  for (const role of ["shep", "shep-bg", "", "lead", "builder", "judge", "autopilot"]) {
    const at = { ...desk, role, terminals, selfTerminal: "t2" };
    for (const command of commands) {
      const bare = decided(command, at).action;
      for (const wrapped of [...launchers.map((launcher) => `${launcher} ${command}`), `hc run --bg ${line(command)}`])
        expect(decided(wrapped, at).action, `${role}: ${wrapped}`).toBe(bare);
    }
  }
  for (const command of [
    "hc exec git push --force origin master",
    "hc exec bash -c 'hc send t51n hi'",
    "hc exec --on vps -- gh pr merge 3",
    "hc run --bg --name x -- env GIT_DIR=/other git push --force origin master",
  ])
    expect(decided(command, { ...desk, terminals }), command).toMatchObject({ action: "block" });
  // An --env, in either form, is set for the command as env's would be.
  for (const command of [
    "env GIT_CONFIG_KEY_0=core.hooksPath",
    "hc exec --env GIT_CONFIG_KEY_0=core.hooksPath",
    "hc exec --env=GIT_CONFIG_KEY_0=core.hooksPath",
  ])
    expect(decided(`${command} git commit -m x`), command).toMatchObject({
      action: "block",
      reason: expect.stringMatching(/hooksPath/),
    });
  // A terminal named on another machine is that machine's, never this one's t2.
  for (const command of ["hc exec --on vps hc send t2 hi", "hc run --on vps 'hc send t2 hi'"])
    expect(decided(command, { ...desk, terminals }), command).toStrictEqual({
      action: "need-terminal",
      target: "vps/t2",
    });
  // A template's task is text for the agent it starts, not a command.
  expect(decided("hc run --bg --name x bstack-builder 'git push --force origin master'")).toStrictEqual({
    action: "allow",
  });
});

test("the extension asks hc whose terminal it is: its own, a child it started, or a bstack sibling's lead", async () => {
  vi.stubEnv("BERCAIL_ROLE", "");
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  // t0 is the desk's space shell, its parent; t2 is the builder the desk started with bercail sibling.
  const terminals: Record<string, { address: string; parent: string | null; labels?: Record<string, string> }> = {
    t0: { address: "t0", parent: null },
    // A label anyone may change: it lets nothing through.
    t1: { address: "t1", parent: "t0", labels: { "bercail.role": "bstack-builder" } },
    t2: { address: "t2", parent: "t1" },
    build: { address: "t2", parent: "t1" },
    t9: { address: "t9", parent: "t8" },
    t8: { address: "t8", parent: null },
  };
  const exec = vi.fn(async (cmd: string, args: string[]) => {
    if (cmd !== "hc") return { code: 0, stdout: "{}", stderr: "" };
    const found = args[0] === "get" ? terminals[args[1]] : undefined;
    return found
      ? { code: 0, stdout: JSON.stringify({ argv: ["pi"], foreground: null, ...found }), stderr: "" }
      : { code: 3, stdout: "", stderr: "not_found" };
  });
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: "/work", ui: {} };
  const call = (command: string) => handlers.tool_call({ toolName: "bash", toolCallId: "h", input: { command } }, ctx);
  const refused = { block: true, reason: expect.stringMatching(/Shep's dispatch/) };
  for (const command of ["hc send t1 hi", "hc send t2 hi", "hc keys build enter"])
    expect(await call(command), command).toBeUndefined();
  // It can type into its child, but cannot make that child the parent of a new run.
  expect(await call("hc run --parent t1 true")).toBeUndefined();
  expect(await call("hc run --parent t2 true")).toMatchObject({ block: true });
  expect(await call("HC_TERMINAL_ID=t2 hc run --parent t2 true")).toMatchObject({ block: true });
  // Not its space shell or another desk. A name hc does not know, or another machine's t2,
  // may be the person's picker.
  for (const command of ["hc send t0 hi", "hc send t9 hi", "hc send t8 hi"])
    expect(await call(command), command).toMatchObject(refused);
  for (const command of ["hc send gone hi", "hc send vps/t2 hi"])
    expect(await call(command), command).toMatchObject({ block: true, reason: expect.stringMatching(/picker/) });
  // Handed to hc exec, it is looked up the same.
  expect(await call("hc exec bash -c 'hc send t9 hi'")).toMatchObject(refused);
  expect(await call("hc exec bash -c 'hc send t2 hi'")).toBeUndefined();
  expect(await call("hc exec --on vps hc send t2 hi")).toMatchObject({ block: true });
  expect(exec).toHaveBeenCalledWith("hc", ["get", "t9", "--json"], expect.anything());
  // An autopilot desk is a desk: its space shell is not its lead.
  vi.stubEnv("BERCAIL_ROLE", "autopilot");
  expect(await call("hc send t0 hi")).toMatchObject(refused);
  // A sibling bercail started (BERCAIL_SIBLING=1) reports to the lead that started it, and to no other terminal.
  vi.stubEnv("BERCAIL_SIBLING", "1");
  for (const role of ["builder", "autopilot"]) {
    vi.stubEnv("BERCAIL_ROLE", role);
    vi.stubEnv("HC_TERMINAL_ID", "t2");
    expect(await call("hc send t1 'done'"), role).toBeUndefined();
    expect(await call("hc send t0 'done'"), role).toMatchObject(refused);
  }
  // A terminal with no BERCAIL_SIBLING types into no parent, whatever its label says.
  vi.stubEnv("BERCAIL_SIBLING", "");
  vi.stubEnv("HC_TERMINAL_ID", "t2");
  expect(await call("hc send t1 'done'")).toMatchObject(refused);
  // With no terminal of its own (a headless run), every terminal is another's.
  vi.stubEnv("HC_TERMINAL_ID", "");
  expect(await call("hc send t1 hi")).toMatchObject(refused);
});

test("no agent, Shep included, types into the person's terminal picker or through an hc path the guard cannot read", () => {
  const terminals = { t7: "picker", t51n: "other", t2: "own" } as const;
  const picker = { action: "block", reason: expect.stringMatching(/^t7 runs the person's terminal picker/) };
  const attach = { action: "block", reason: expect.stringMatching(/^hc attach without --observe/) };
  for (const role of ["shep", "shep-bg", "", "builder", "judge", "autopilot"]) {
    const at = { ...desk, role, terminals };
    for (const command of ["hc send t7 'y'", "hc keys t7 1 enter", "hc interrupt t7", "hc exec bash -c 'hc keys t7 y'"])
      expect(decided(command, at), `${role}: ${command}`).toStrictEqual(picker);
    // A target it cannot read may be the picker.
    for (const command of ['hc send "$(cat picker)" y', "hc keys `cat picker` y", "hc send $T y"])
      expect(decided(command, at), `${role}: ${command}`).toMatchObject({
        action: "block",
        reason: expect.stringMatching(/cannot read which terminal/),
      });
    // Another machine's terminal is looked up, which refuses it (the extension's test).
    expect(decided("hc keys machine/t7 y", at), role).toStrictEqual({ action: "need-terminal", target: "machine/t7" });
    for (const command of ["hc attach t7", "hc attach", "hc --json attach t51n", "hc", "hc --json", "hc connect"])
      expect(decided(command, at), `${role}: ${command}`).toStrictEqual(attach);
    for (const command of [
      "hc attach --observe t7",
      "hc attach --help",
      "hc --version",
      "hc --skill",
      "hc connect -h",
      "hc read t7",
    ])
      expect(decided(command, at), `${role}: ${command}`).toStrictEqual({ action: "allow" });
    expect(decided("hc send t2 hi", at), role).toStrictEqual({ action: "allow" });
  }
  // Shep still types into another terminal.
  expect(decided("hc send t51n hi", { ...desk, role: "shep", terminals })).toStrictEqual({ action: "allow" });
});

test("the extension knows the picker by what runs in a terminal, and counts one hc cannot describe as the picker", async () => {
  vi.stubEnv("BERCAIL_ROLE", "shep");
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  const node = ["node", "/home/me/.local/share/bercail/shep/pi/question-cli.ts", "pick"];
  const terminals: Record<string, object> = {
    t1: { address: "t1", parent: null, argv: ["pi"] },
    // The picker hc started, as a shell line, and one the person started in their own shell.
    t3: { address: "t3", parent: null, argv: ["sh", "-c", "bercail shep pick"], foreground: null },
    t4: { address: "t4", parent: null, argv: ["bash"], foreground: { argv: ["bash", "/bin/bercail", "shep", "pick"] } },
    t5: { address: "t5", parent: null, argv: ["bash"], foreground: { argv: node } },
    // A label says nothing: an agent can set one.
    t6: { address: "t6", parent: null, argv: ["bash"], foreground: null, labels: { "bercail.role": "picker" } },
    t8: { address: "t8", parent: null, argv: ["bash"], foreground: { argv: ["vim", "notes.md"] } },
    // A reply that does not say what runs.
    t9: { address: "t9", parent: null },
    t10: { address: "t10", parent: null, argv: ["bash"], foreground: { argv: "bash" } },
  };
  const exec = vi.fn(async (cmd: string, args: string[]) => {
    if (cmd !== "hc") return { code: 0, stdout: "{}", stderr: "" };
    if (args[1] === "garbled") return { code: 0, stdout: "not json", stderr: "" };
    const found = args[0] === "get" ? terminals[args[1]] : undefined;
    return found
      ? { code: 0, stdout: JSON.stringify(found), stderr: "" }
      : { code: 3, stdout: "", stderr: "not_found" };
  });
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: "/work", ui: {} };
  const call = (command: string) => handlers.tool_call({ toolName: "bash", toolCallId: "p", input: { command } }, ctx);
  const picker = { block: true, reason: expect.stringMatching(/runs the person's terminal picker/) };
  // Shep: by argv, by foreground, when hc get fails or says nothing it reads, and on another machine.
  for (const target of ["t3", "t4", "t5", "t9", "t10", "gone", "garbled", "machine/t7"])
    for (const verb of ["send", "keys", "interrupt"])
      expect(await call(`hc ${verb} ${target}${verb === "interrupt" ? "" : " y"}`), `${verb} ${target}`).toMatchObject(
        picker,
      );
  for (const command of ["hc send t6 hi", "hc send t8 hi", "hc keys t1 enter"])
    expect(await call(command), command).toBeUndefined();
  // A desk is refused the picker for the same reason, before it is refused another's terminal.
  vi.stubEnv("BERCAIL_ROLE", "");
  for (const command of ["hc send t3 y", "hc keys t5 y", "hc interrupt t4"])
    expect(await call(command), command).toMatchObject(picker);
  // Shep with no terminal of its own, or one hc cannot read, still finds the picker.
  vi.stubEnv("BERCAIL_ROLE", "shep");
  for (const self of ["", "garbled"]) {
    vi.stubEnv("HC_TERMINAL_ID", self);
    expect(await call("hc send t5 y"), self).toMatchObject(picker);
    expect(await call("hc send t8 hi"), self).toBeUndefined();
  }
});

test("the extension refuses a git step that changes HEAD, the index or refs while an earlier call of its message does too", async () => {
  vi.stubEnv("HC_TERMINAL_ID", "t1");
  vi.stubEnv("BERCAIL_ROLE", "");
  const handlers: Record<string, (event: unknown, ctx: unknown) => Promise<unknown>> = {};
  const exec = vi.fn(async () => ({ code: 0, stdout: JSON.stringify({ repo: "/work", policy: {} }), stderr: "" }));
  guard({ on: (name: string, handler: never) => (handlers[name] = handler), registerCommand() {}, exec } as never);
  const ctx = { hasUI: true, cwd: "/work", ui: { confirm: vi.fn(async () => true) } };
  // One assistant message of these bash calls, checked in order as Pi does before it runs any.
  const batch = async (...commands: string[]) => {
    const calls = commands.map((command, i) => ({
      type: "toolCall",
      id: `c${i}`,
      name: "bash",
      arguments: { command },
    }));
    await handlers.message_end({ message: { role: "assistant", content: calls } }, ctx);
    const results = [];
    for (const { id, arguments: input } of calls)
      results.push(await handlers.tool_call({ toolName: "bash", toolCallId: id, input }, ctx));
    return results;
  };
  const refused = (now: string, earlier: string) => ({
    block: true,
    reason: expect.stringMatching(
      new RegExp(`^${now} changes HEAD, the index or refs, and so does ${earlier} in an earlier call`),
    ),
  });
  // The rebase follow-ups that raced: commit, rebase and soft reset; reset, fast-forward and apply.
  expect(await batch("git commit -qm wip", "git rebase origin/master", "git reset --soft origin/master")).toStrictEqual(
    [undefined, refused("git rebase", "git commit"), refused("git reset", "git commit")],
  );
  expect(
    await batch(
      "git reset --hard origin/master",
      "git -C /work merge --ff-only feature",
      "git apply --index fix.patch",
    ),
  ).toStrictEqual([undefined, refused("git merge", "git reset"), refused("git apply", "git reset")]);
  expect(await batch("bercail catch-up .", "git add -A")).toStrictEqual([
    undefined,
    refused("git add", "bercail catch-up"),
  ]);
  // Within one call the shell runs them one after another; a later message starts over.
  expect(await batch("git add -A && git commit -qm wip && git rebase origin/master")).toStrictEqual([undefined]);
  expect(await batch("git stash")).toStrictEqual([undefined]);
  // Reads, a worktree-only apply and git's help run beside one, and so does the first such step.
  expect(
    await batch(
      "git status",
      "git log --oneline -3",
      "git checkout feature",
      "git apply fix.patch",
      "git stash list",
      "git switch --help",
    ),
  ).toStrictEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  // Git's other names for staging, its plumbing, and branch, tag and apply flags that write.
  for (const [step, command] of [
    ["git stage", "git stage -A"],
    ["git update-index", "git update-index --refresh"],
    ["git read-tree", "git read-tree HEAD"],
    ["git branch", "git branch -m old new"],
    ["git branch", "git branch topic"],
    ["git tag", "git tag -d v1"],
    ["git apply", "git apply -3v fix.patch"],
    ["git apply", "git apply -N fix.patch"],
    ["git restore", "git restore -SW ."],
    ...[
      "pull",
      "cherry-pick abc",
      "revert abc",
      "am fix.mbox",
      "rm -q a",
      "mv a b",
      "update-ref refs/heads/x HEAD",
    ].map((args) => [`git ${args.split(" ")[0]}`, `git ${args}`]),
    // A read flag past the first word may be a value or a path, and --apply or a --no-* may undo it.
    ["git commit", "git commit -m --dry-run"],
    ["git checkout", "git checkout HEAD -- --help"],
    ["git add", "git add -- -notes"],
    ["git apply", "git apply --check --index --apply fix.patch"],
    ["git commit", "git commit --message --dry-run"],
    ["git apply", "git apply --index --directory --check fix.patch"],
    ["git add", "git add -A -n"],
    ["git apply", "git apply --check --no-check --index -"],
    ["git apply", "git apply --stat --no-stat --cached fix.patch"],
    ["git commit", "git commit --dry-run --no-dry-run -qm wip"],
  ])
    expect(await batch("git commit -qm wip", command), command).toStrictEqual([undefined, refused(step, "git commit")]);
  // Their listings, and help, dry runs and checks as the first word, read only.
  for (const command of [
    "git branch --contains HEAD",
    "git branch -vv",
    "git tag -l",
    "git apply -C3 --stat fix.patch",
    "git apply --check --index fix.patch",
    "git add -n .",
    "git commit --dry-run",
    "git stash --help",
    "git stash create",
    "git apply --stat --cached fix.patch",
    'git branch -al "feat*"',
  ])
    expect(await batch("git commit -qm wip", command), command).toStrictEqual([undefined, undefined]);
  // Inside a shell it starts, or a substitution, it is the same step.
  expect(
    await batch("git switch feature", "bash -c 'cd /work && git stash pop'", "echo $(git checkout -)"),
  ).toStrictEqual([undefined, refused("git stash", "git switch"), refused("git checkout", "git switch")]);
  // A step the guard refused runs nothing, so the next one is the first.
  expect(await batch("git commit --no-verify -qm wip", "git commit -qm wip", "git rebase origin/master")).toStrictEqual(
    [{ block: true, reason: expect.stringMatching(/--no-verify/) }, undefined, refused("git rebase", "git commit")],
  );
});
