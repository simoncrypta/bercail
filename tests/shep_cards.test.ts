import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { cli, read, shep } from "./shep.ts";
import { ROOT } from "./shell.ts";

it("question commands use Shep's scratch state and never infer an answer", (ctx) => {
  const { state, command, checked } = shep(ctx);
  expect(JSON.parse(checked("questions", "--json", "--all"))).toMatchObject({
    version: 1,
    questions: [],
    selected: null,
  });
  expect(statSync(join(state, "questions.lock")).isFile()).toBe(true);
  const list = checked("questions");
  expect(list).toContain("no action authority");
  expect(list).toContain("0 pending");
  expect(command("question", "check", "Q1@1")).toEqual({
    status: 1,
    output: expect.stringContaining("unknown question revision"),
  });
  expect(existsSync(join(state, "questions.json"))).toBe(false);
});

function cards(ctx: TestContext) {
  const shell = shep(ctx);
  const { dir, run, checked } = shell;
  const repo = join(dir, "repo");
  expect(run(["git", "init", "-q", repo]).status).toBe(0);
  function question(action: string, data: object) {
    return run([...cli, "question", action], { input: JSON.stringify(data) });
  }
  function create(requestId: string, extra: object = {}) {
    return question("create", {
      requestId,
      kind: "planning",
      prompt: "Which desk first?",
      options: ["auth", "search"],
      origin: { event: "chat", session: "shep-1", entry: null },
      repo,
      issue: null,
      topic: requestId,
      desk: null,
      base: null,
      action: null,
      ...extra,
    });
  }
  const list = (...flags: string[]) => JSON.parse(checked("questions", ...flags));
  return { ...shell, question, create, list };
}

it("questions --json lists what waits on the person, and --all the whole ledger", (ctx) => {
  const { create, question, list, command } = cards(ctx);
  for (const id of ["kept", "moot"]) expect(create(id).status).toBe(0);
  expect(question("withdraw", { requestId: "w", token: "Q2@1", reason: "moot" }).status).toBe(0);
  expect(list("--json")).toEqual({ landing: [], pending: [expect.objectContaining({ id: "Q1", revision: 1 })] });
  for (const flags of [
    ["--json", "--all"],
    ["--all", "--json"],
  ])
    expect(list(...flags).questions).toMatchObject([{ status: "pending" }, { status: "withdrawn" }]);
  for (const flags of [["--json --all"], ["--json", "--typo"]])
    expect(command("questions", ...flags)).toEqual({
      status: 2,
      output: expect.stringContaining("usage: bercail shep questions [--json [--all]]"),
    });
});

it("shep pick is an unknown command, and answers no card", (ctx) => {
  const { create, command, list } = cards(ctx);
  expect(create("plan").status).toBe(0);
  const refused = command("pick");
  expect(refused).toEqual({ status: 2, output: expect.stringContaining("usage: bercail shep run |") });
  expect(refused.output).not.toContain("| pick |");
  expect(command("question", "pick")).toEqual({
    status: 1,
    output: expect.stringContaining("usage: question-cli.ts list |"),
  });
  expect(list("--json").pending).toMatchObject([{ id: "Q1", status: "pending" }]);
});

it("[shep] decision_timeout sets a reversible question's deadline, in the helper and in Shep's Pi", (ctx) => {
  const { create, config, launch } = cards(ctx);
  function timeout(value: string) {
    writeFileSync(config, `[shep]\ndecision_timeout = ${value}\n`);
  }
  const ask = (id: string) => create(id, { recommendation: { choice: "auth", why: "smaller" }, reversible: true });
  function minutes(id: string) {
    const result = ask(id);
    expect(result.status, result.output).toBe(0);
    const { deadline, createdAt } = JSON.parse(result.output);
    return deadline ? (Date.parse(deadline) - Date.parse(createdAt)) / 60_000 : null;
  }
  expect(minutes("r1")).toBe(30);
  timeout("5");
  expect(minutes("r2")).toBe(5);
  timeout("0");
  expect(minutes("r3")).toBeNull();
  timeout('"soon"');
  expect(ask("r4")).toEqual({
    status: 1,
    output: expect.stringContaining("[shep] decision_timeout must be a whole number of minutes, not soon"),
  });
  timeout("45");
  expect(launch("run").lines).toContain("pi timeout=45");
});

function savedBranch(ctx: TestContext) {
  const shell = cards(ctx);
  const { state, create } = shell;
  expect(create("r1").status).toBe(0);
  const dir = join(state, "discuss");
  mkdirSync(dir, { recursive: true });
  const session = join(dir, "saved branch.jsonl");
  writeFileSync(session, "");
  writeFileSync(join(dir, "Q1-1.json"), JSON.stringify({ session, cwd: join(dir, "gone") }));
  return shell;
}

for (const [signal, phase] of [
  ["SIGTERM", "during catalog lookup"],
  ["SIGHUP", "during Pi"],
  ["SIGTERM", "during Pi"],
  ["SIGTERM", "at Enter"],
] as const) {
  it(`Discuss exits on ${signal} ${phase}`, async (ctx) => {
    const { pi, start, stub, log } = savedBranch(ctx);
    const stuck = `trap '' HUP TERM; echo "$1" > "$LOG"; exec sleep 30`;
    if (phase === "during catalog lookup") stub("pi", stuck);
    else pi(phase === "at Enter" ? "exit 17" : stuck);
    const child = start([...cli, "discuss", "Q1@1"], "pipe");
    const deadline = { signal: AbortSignal.timeout(15_000) };
    if (phase === "at Enter") {
      const [prompt] = await once(child.stdout!, "data", deadline);
      expect(String(prompt)).toContain("Press Enter to close.");
    } else {
      const arg = phase === "during Pi" ? "--model" : "--offline";
      await vi.waitFor(() => expect(read(log).trim()).toBe(arg), { timeout: 15_000 });
    }
    const ended = once(child, "exit", deadline);
    child.kill(signal);
    expect(await ended).toEqual([null, signal]);
    child.stdin!.end();
  });
}

it("compiled Discuss keeps the deployed GPT-only pin, gives Pi stdin and shows its exit before closing", (ctx) => {
  const { home, config, lead, run, pi } = savedBranch(ctx);
  writeFileSync(config, '[shep]\nmodel = "fake/other"\n');
  writeFileSync(join(dirname(lead), "models"), "gpt_only=true\ngpt=openai/gpt-6.3-astra#high\n");
  pi('read -r line; echo "$PWD $1 $2 $line"; exit 17');
  const result = run(["node", join(ROOT, "src/main.ts"), "shep", "context", "--", "discuss", "Q1@1"], {
    env: { BERCAIL_ROOT: ROOT, BERCAIL_SELF: cli[0] },
    input: "hello\n\n",
  });
  expect(result).toEqual({
    status: 0,
    output: `${home} --model openai/gpt-6.3-astra:high hello\n\nShep (pi) exited with code 17. Press Enter to close.\n`,
  });
});

it("Discuss runs a read-only Pi on a branch of Shep's session at the question, and reopens on it", (ctx) => {
  const { state, share, config, create, launch } = cards(ctx);
  writeFileSync(config, '[shep]\nmodel = "opencode-go/kimi-k3.1-pro#medium"\n');
  const sessions = join(state, "pi-sessions");
  mkdirSync(sessions, { recursive: true });
  mkdirSync(join(state, "workspace"));
  // a1 asked the question. The later turn must not appear in the branch.
  writeFileSync(
    join(sessions, "2026-11-15T12-00-00-000Z_shep-1.jsonl"),
    `{"type":"session","version":3,"id":"shep-1","timestamp":"2026-11-15T12:00:00Z","cwd":"/w"}
{"type":"message","id":"u1","parentId":null,"timestamp":"t","message":{"role":"user","content":"next?"}}
{"type":"message","id":"a1","parentId":"u1","timestamp":"t","message":{"role":"assistant","content":[{"type":"text","text":"A or B?"}]}}
{"type":"message","id":"u2","parentId":"a1","timestamp":"t","message":{"role":"user","content":"later"}}
`,
  );
  expect(
    create("r1", {
      prompt: "Which first?",
      options: ["A", "B"],
      topic: "plan",
      origin: { event: "chat", session: "shep-1", entry: "a1" },
    }).status,
  ).toBe(0);
  const { lines, argv, args } = launch("discuss", "Q1@1");
  expect(lines).toContain(`pi cwd=${state}/workspace inbox= role=discuss anthropic=unset discuss=Q1@1`);
  for (const want of [
    "--model opencode-go/kimi-k3.1-pro:medium",
    "-e npm:pi-claude-bridge@0.12.0",
    "-e /x/fallback.ts",
    `-e ${share}/pi/discuss.ts`,
    "--tools read,grep,find,ls",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
  ])
    expect(args).toContain(` ${want} `);
  expect(args).not.toMatch(
    /inbox\.ts|question-commands\.ts|compaction\.ts|--continue|--session-dir|--skill|--append-system-prompt|--approve/,
  );
  expect(argv).toContain("--session");
  const branch = argv[argv.indexOf("--session") + 1]!;
  expect(branch.startsWith(`${state}/discuss/sessions/`)).toBe(true);
  expect(JSON.parse(read(branch).trimEnd().split("\n").at(-1)!).id).toBe("a1");
  expect(readdirSync(sessions, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())).toHaveLength(1);
  expect(launch("discuss", "Q1@1").argv).toContain(branch);
  writeFileSync(config, '[shep]\nmodel = "opencode-go/kimi-free:medium"\n');
  expect(launch("discuss", "Q1@1").argv).toEqual([]);
});
