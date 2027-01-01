// Shep's context on Pi, live: `bercail shep run` starts the installed Pi in a
// terminal, in a temp HOME, on a scripted offline model. It proves that Pi loads
// Shep's workspace settings, compacts manually and at [shep] compact_at, and
// rolls over to a fresh, seeded session. The model gets the current rule once
// at each step, outside the board and decisions stored in the session.
// Usage: node tests/shep_context_live.ts ROOT PI
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Term, fail, fails, killAll, pass, sleep, waitFor } from "./live_term.ts";

const [ROOT, PI] = process.argv.slice(2) as [string, string];

type Message = { role?: string; content?: unknown; usage?: { totalTokens: number } };
type Entry = {
  type?: string;
  message?: Message;
  summary?: string;
  details?: { by?: string; reason?: string };
  tokensBefore?: number;
};

function sessionFiles(sessions: string): string[] {
  return readdirSync(sessions, { recursive: true, encoding: "utf8" })
    .filter((p) => p.endsWith(".jsonl"))
    .map((p) => join(sessions, p))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

function entries(path: string): Entry[] {
  const out: Entry[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

function textOf(msg: Message): string {
  const c = msg.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c))
    return c
      .filter((p): p is { text?: string } => typeof p === "object" && p !== null)
      .map((p) => p.text ?? "")
      .join("\n");
  return "";
}

const replies = (path: string): string[] =>
  entries(path)
    .filter((e) => e.type === "message" && e.message?.role === "assistant")
    .map((e) => textOf(e.message!));

const compactions = (path: string): Entry[] => entries(path).filter((e) => e.type === "compaction");

function run(cmd: string, args: string[], opts: Parameters<typeof spawnSync>[2] = {}): void {
  const r = spawnSync(cmd, args, opts);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} exited ${r.status ?? r.signal}`);
}

async function body(dir: string): Promise<void> {
  const home = join(dir, "home");
  const state = join(dir, "state");
  const binp = join(dir, "bin");
  const share = join(home, ".local/share/bercail/shep");
  for (const p of [
    join(home, ".config/bercail"),
    join(state, "bercail/shep"),
    binp,
    join(share, "pi"),
    join(home, ".local/share/bercail/pi"),
  ])
    mkdirSync(p, { recursive: true });
  symlinkSync(PI, join(binp, "pi"));
  for (const rel of [
    "SHEP.md",
    "pi/inbox.ts",
    "pi/follower.ts",
    "pi/compaction.ts",
    "pi/questions.ts",
    "pi/question-commands.ts",
    "pi/question-target.ts",
    "pi/question-cli.ts",
    "pi/fold.ts",
  ])
    copyFileSync(join(ROOT, "shep", rel), join(share, rel));
  symlinkSync(join(ROOT, "bstack/pi/extensions"), join(home, ".local/share/bercail/pi/extensions"));
  // `bercail shep run` loads the desk extension from the install (lib/shep.sh).
  mkdirSync(join(home, ".local/share/bercail/pi-extensions"), { recursive: true });
  copyFileSync(
    join(ROOT, "config/pi/extensions/bercail-desk.ts"),
    join(home, ".local/share/bercail/pi-extensions/bercail-desk.ts"),
  );
  writeFileSync(
    join(home, ".local/share/bercail/pi/lead.json"),
    JSON.stringify([
      "pi",
      "--model",
      "fake/desk:high",
      "-e",
      join(ROOT, "tests/shep_context_provider.ts"),
      "-e",
      join(ROOT, "bstack/pi/extensions/guard.ts"),
    ]),
  );
  const config = join(home, ".config/bercail/config.toml");
  const configure = (compactAt: number) =>
    writeFileSync(config, `[shep]\nmodel = "fake/model:high"\ncompact_at = ${compactAt}\nkeep_recent = 2000\n`);
  configure(0);
  mkdirSync(join(home, ".pi/agent"), { recursive: true });
  writeFileSync(
    join(home, ".pi/agent/settings.json"),
    JSON.stringify({ defaultProvider: "fake", defaultModel: "desk" }),
  );
  // One known repo, from Shep's extras file, with one job in its beads.
  const repo = join(dir, "app");
  run("git", ["init", "-q", repo], { stdio: "inherit" });
  mkdirSync(join(repo, ".beads"));
  writeFileSync(join(state, "bercail/shep/repos"), `${repo}\n`);
  writeFileSync(
    join(binp, "bd"),
    `#!/bin/sh\n[ "$1" = list ] && printf '%s\\n' '[{"id":"live-1","title":"Live job","status":"in_progress"}]'\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(binp, "hc"), `#!/bin/sh\n[ "$1" = ls ] && printf '{"terminals":[]}\\n'\nexit 0\n`, {
    mode: 0o755,
  });

  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("PI_") && !k.startsWith("HC_") && !k.startsWith("BERCAIL_") && k !== "BASH_ENV",
    ),
  );
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: state,
    XDG_DATA_HOME: join(dir, "data"),
    XDG_CACHE_HOME: join(dir, "cache"),
    PATH: `${binp}:/usr/bin:/bin`,
    TERM: "xterm-256color",
    PI_OFFLINE: "1",
    HERDR_APP_BIN: join(dir, "no-herdr-app"),
    __MISE_BASH_ENV_LOADED: "1",
  });
  const shepDir = join(state, "bercail/shep");
  const sessions = join(shepDir, "pi-sessions");
  const bercail = join(ROOT, "bin/bercail");

  const start = async (n: number): Promise<Term> => {
    const log = join(dir, `term${n}.log`);
    const term = await Term.start([bercail, "shep", "run"], { env, cwd: dir, log });
    // A resumed session can initially draw history without its footer. Wait
    // for terminal input mode, not a context meter that needs another redraw.
    await waitFor("Pi's terminal input", () => readFileSync(log).includes("\x1b[?2004h"), { timeout: 60 });
    await sleep(1000);
    return term;
  };

  const answered = (prompt: string, timeout = 60) =>
    waitFor(
      `a reply to '${prompt}'`,
      () => replies(sessionFiles(sessions).at(-1)!).some((r) => r.startsWith(`Shep ok: ${prompt}`)),
      { timeout },
    );

  const rule = (...args: string[]) => run(bercail, ["shep", ...args], { env, stdio: ["inherit", "ignore", "inherit"] });
  const checkRule = (expected: string) => {
    const seen = readFileSync(join(home, "provider-rules"), "utf8");
    if (seen !== expected) fail(`provider expected only ${expected}, got '${seen}'`);
  };

  // Measure Shep's starting context before setting a limit between the
  // scripted medium (~4k tokens) and big (~27k) replies.
  rule("remember", "LIVE-RULE-LAUNCH", "--scope", "app");
  let shep = await start(1);
  const term1 = readFileSync(join(dir, "term1.log"));
  if (term1.includes("Trust") && term1.includes("project")) fail("Pi asked to trust Shep's workspace");
  await shep.type("hello");
  if (!(await answered("hello"))) return;
  checkRule("LIVE-RULE-LAUNCH");
  const session = sessionFiles(sessions).at(-1)!;
  await shep.stop(10);
  const initial = entries(session).find(
    (e) => e.message?.role === "assistant" && textOf(e.message) === "Shep ok: hello",
  )?.message?.usage?.totalTokens;
  if (!initial) return fail("missing token usage for hello");
  const compactAt = initial + 12000;
  // Resume a rollover from before durable questions. The last section was rules.
  const oldRules = "## Standing rules from the person\n- LIVE-RULE-OLD";
  const oldSeed = `bercail rollover (then): Shep started this session fresh.\n\n## Job board\nold\n\n${oldRules}`;
  const history = entries(session);
  const firstUser = history.find((e) => e.message?.role === "user")!.message!;
  firstUser.content = [{ type: "text", text: oldSeed }];
  writeFileSync(session, history.map((e) => JSON.stringify(e) + "\n").join(""));
  configure(compactAt);
  appendFileSync(config, "rollover = true\n");
  shep = await start(2);
  const settings = JSON.parse(readFileSync(join(shepDir, "workspace/.pi/settings.json"), "utf8"));
  const want = {
    enabled: true,
    keepRecentTokens: 2000,
    modelOverrides: { "fake/model": { keepRecentTokens: 2000, reserveTokens: 64000 - compactAt } },
  };
  if (!isDeepStrictEqual(settings.compaction, want)) fail(`settings: ${JSON.stringify(settings)}`);
  pass("Shep starts on its workspace settings, with no trust question");

  // "medium" gives /compact more than keep_recent to summarize.
  await shep.type("medium");
  await waitFor("the medium reply", () => replies(session).some((r) => r.startsWith("Shep medium:")), { timeout: 60 });
  await shep.type("then");
  await answered("then");
  checkRule("LIVE-RULE-LAUNCH");
  if (compactions(session).length) return fail("compacted before the context reached compact_at");
  rule("forget", "1");
  rule("remember", "LIVE-RULE-COMPACT", "--scope", "app");
  await shep.type("/compact");
  if (!(await waitFor("the /compact entry", () => compactions(session).length === 1, { timeout: 60 }))) return;
  checkRule(""); // The summarizer must not see the old seed's rules either.
  let c = compactions(session)[0]!;
  const s = c.summary ?? "";
  if (s.includes("LIVE-RULE-")) fail("/compact persisted a standing rule");
  for (const wantText of ["- live-1: Live job [in_progress] · no desk · -", "LIVE-DECISION: ship live-1 once reviewed"])
    if (!s.includes(wantText)) fail(`/compact summary lacks '${wantText}': ${s}`);
  // Pi's cut falls between "medium" and its long reply.
  const talk = s.split("## Recent exchanges with the person")[1] ?? "";
  if (!talk.includes("> medium\n\nShep's reply is in the messages kept") || /^> (?:then|bercail rollover)/m.test(talk))
    fail(`/compact exchanges: ${talk}`);
  if (c.details?.by !== "bercail-shep" || c.details?.reason !== "manual")
    fail(`compaction details: ${JSON.stringify(c.details)}`);
  await shep.type("after compact");
  if (!(await answered("after compact"))) return;
  checkRule("LIVE-RULE-COMPACT");
  if (sessionFiles(sessions).at(-1) !== session) fail("/compact changed sessions");
  else pass("/compact writes the board and decisions; the session goes on");
  const log = readFileSync(join(shepDir, "compaction.log"), "utf8");
  if (!log.includes("manual compaction: Shep's summary")) fail(`compaction.log: ${log}`);

  // Keep the threshold compaction open until Pi confirms it queued "next".
  const hold = join(home, "hold-compaction");
  const mark = shep.size();
  const shown = (text: string) => waitFor(text, () => shep.screenSince(mark).includes(text), { term: shep });
  writeFileSync(hold, "");
  try {
    await shep.type("big");
    await waitFor("the big reply", () => replies(session).some((r) => r.startsWith("Shep big:")), { timeout: 60 });
    if (!(await shown("Auto-compacting"))) return;
    await shep.type("next");
    if (!(await shown("Queued message for after compaction"))) return;
  } finally {
    rmSync(hold);
  }
  if (await waitFor("a threshold compaction", () => compactions(session).length === 2, { timeout: 90 })) {
    c = compactions(session)[1]!;
    if (c.summary?.includes("LIVE-RULE-")) fail("threshold compaction persisted a standing rule");
    if (c.details?.reason !== "threshold" || !(c.summary ?? "").includes("- live-1: Live job"))
      fail(`threshold compaction: ${JSON.stringify(c.details)} ${(c.summary ?? "").slice(0, 300)}`);
    else if ((c.tokensBefore ?? 0) <= compactAt) fail(`compacted under compact_at: tokensBefore ${c.tokensBefore}`);
    else pass(`past compact_at (${c.tokensBefore} > ${compactAt} tokens) Pi compacts with Shep's summary`);
  }
  await answered("next", 90);
  await shep.stop(10);
  const prompts = entries(session).filter(
    (e) => e.type === "message" && e.message?.role === "user" && textOf(e.message) === "next",
  ).length;
  const echoes = replies(session).filter((r) => r === "Shep ok: next").length;
  if (prompts !== 1 || echoes !== 1) fail(`'next': ${prompts} user entries and ${echoes} replies`);
  else pass("Pi delivers the message queued during automatic compaction exactly once");

  if (sessionFiles(sessions).length !== 1) fail("daily rollover changed sessions at the token limit");

  // Resume the same session, then start a fresh one by hand.
  // Older summaries put the rules immediately before the decisions.
  const compacted = entries(session);
  const previous = compacted.findLast((e) => e.type === "compaction")!;
  previous.summary = `# Shep's state at compaction (then)\n\n## Job board\nold\n\n${oldRules}\n\n## Decisions and open questions\n\n- none`;
  writeFileSync(session, compacted.map((e) => JSON.stringify(e) + "\n").join(""));
  shep = await start(3);
  await shep.type("resumed");
  if (!(await answered("resumed"))) return;
  checkRule("LIVE-RULE-COMPACT");
  rule("forget", "1");
  rule("remember", "LIVE-RULE-ROLLOVER", "--scope", "app");
  await shep.type("/shep-rollover");
  if (!(await waitFor("a rollover session", () => sessionFiles(sessions).length === 2, { timeout: 90 }))) return;
  const fresh = sessionFiles(sessions).at(-1)!;
  const first = entries(fresh)
    .filter((e) => e.type === "message")
    .map((e) => textOf(e.message!));
  const seedText = first[0] ?? "";
  if (!(
    seedText.startsWith("bercail rollover") &&
    seedText.includes(session) &&
    seedText.includes("- live-1: Live job") &&
    seedText.includes("> resumed\n\nShep:\n\n> Shep ok: resumed") &&
    !seedText.includes("LIVE-RULE-")
  ))
    fail(`rollover seed: ${seedText.slice(0, 400)}`);
  if (compactions(session).length !== 2)
    fail(`the rollover compacted the old session too: ${compactions(session).length}`);
  await shep.type("in the new session");
  if (!(await answered("in the new session"))) return;
  checkRule("LIVE-RULE-ROLLOVER");
  if (sessionFiles(sessions).at(-1) !== fresh) fail("rollover did not keep the new session");
  else pass("rollover starts a fresh session seeded with the board; the old one is kept");
  await shep.stop(10);
}

const dir = mkdtempSync(join(tmpdir(), "shep-context-live."));
try {
  await body(dir);
} finally {
  killAll();
  if (!fails.length && !process.env.KEEP) rmSync(dir, { recursive: true, force: true });
  else console.error(`kept: ${dir}`);
}
process.exit(fails.length ? 1 : 0);
