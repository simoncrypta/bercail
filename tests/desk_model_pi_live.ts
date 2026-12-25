// Disposable Pi TUI desk on a fake provider: `bercail desk model` switches it
// from opus to fable and back, the footer and session show each switch, and an
// hc chat message that says /model switches nothing. Shep follow-ups reach its
// session as DATA, one of them while a run is busy.
// Usage: node tests/desk_model_pi_live.ts ROOT PI
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Term, fail, fails, pass, sleep, waitFor } from "./live_term.ts";

const [ROOT, PI] = process.argv.slice(2) as [string, string];
const EXT = join(ROOT, "config/pi/extensions/bercail-desk.ts");
const PROVIDER = join(ROOT, "tests/desk_model_pi_provider.ts");

type Entry = {
  type?: string;
  provider?: string;
  modelId?: string;
  customType?: string;
  details?: { authority?: boolean; requestId?: string };
  data?: { to?: string; aborted?: boolean };
  message?: {
    role?: string;
    model?: string;
    content?: unknown;
    stopReason?: string;
    customType?: string;
    details?: { authority?: boolean; requestId?: string };
  };
};

const entries = (path: string): Entry[] =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));

async function main(run: string): Promise<void> {
  const home = join(run, "home");
  const state = join(run, "state");
  const project = join(run, "project");
  const sessions = join(run, "sessions");
  const fake = join(run, "bin");
  for (const path of [join(home, ".config"), join(home, ".local/share/bercail/pi"), state, project, sessions, fake])
    mkdirSync(path, { recursive: true });
  mkdirSync(join(run, "run"), { mode: 0o700 });
  chmodSync(join(run, "run"), 0o700);
  const hcLog = join(run, "hc.log");
  // hc: t9 is a live desk; labels are logged.
  writeFileSync(
    join(fake, "hc"),
    "#!/bin/bash\n" +
      `printf '%s\\n' "$*" >>${hcLog}\n` +
      `if [[ $1 == label && -f '${project}/cancel' ]]; then echo ready >'${project}/labeling'; sleep 2; fi\n` +
      "[[ $1 == get ]] || exit 0\n" +
      `echo '{"address":"t9","state":"live","labels":{"bercail.role":"agent","bercail.space":"sp1"}}'\n`,
    { mode: 0o755 },
  );
  symlinkSync(PI, join(fake, "pi"));
  // A manual session on a model outside the GPT-only dispatch pair.
  const profile = join(home, ".local/share/bercail/pi");
  mkdirSync(join(profile, "extensions"));
  for (const file of ["fallback.ts", "model-pin.ts", "provider-error.ts"])
    copyFileSync(join(ROOT, "bstack/pi/extensions", file), join(profile, "extensions", file));
  writeFileSync(
    join(profile, "models"),
    "gpt_only=true\ngpt=openai/gpt-6.3-astra#high\njudge=openai/gpt-6.2-sol#high\n",
  );
  writeFileSync(join(profile, "lead.json"), JSON.stringify(["pi", "--model", "fake/opus:high", "-e", PROVIDER]));
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(HC_|PI_|HERDR_|BERCAIL_|BEADS_|BD_|GIT_)/.test(k) && k !== "BASH_ENV",
    ),
  );
  mkdirSync(join(run, "tmp"));
  Object.assign(env, {
    HOME: home,
    TMPDIR: join(run, "tmp"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: state,
    XDG_DATA_HOME: join(run, "data"),
    XDG_CACHE_HOME: join(run, "cache"),
    XDG_RUNTIME_DIR: join(run, "run"),
    PATH: `${fake}:${env.PATH}`,
    HC_TERMINAL_ID: "t9",
    HC_BIN: join(fake, "hc"),
    PI_OFFLINE: "1",
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    BERCAIL_DESK_MODEL_WAIT: "15",
  });
  if (spawnSync("git", ["init", "-q", "-b", "main", project], { env }).status !== 0)
    throw new Error("cannot initialize disposable checkout");
  if (
    spawnSync(
      "git",
      [
        "-C",
        project,
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-qm",
        "test",
      ],
      { env },
    ).status !== 0
  )
    throw new Error("cannot commit disposable fixture");
  const record = join(state, "bercail/desk-sessions/t9.json");
  mkdirSync(join(state, "bercail/desk-sessions"), { recursive: true });
  // The wrapper's part: the record names this pid, then Pi takes it over.
  const wrap = join(run, "desk.sh");
  writeFileSync(
    wrap,
    "#!/bin/bash\n" +
      `printf '{"address":"t9","session":"","cwd":"${project}","harness":"pi","space":"sp1",` +
      `"issue":"app-1","args":["--model","fake/opus:high"],"pid":%s}\\n' $$ >${record}\n` +
      `exec pi --offline -ne -e ${PROVIDER} -e ${EXT} -e ${profile}/extensions/fallback.ts --model fake/opus:high --session-dir ${sessions} ` +
      "--no-skills --no-prompt-templates --no-context-files --tools bash\n",
    { mode: 0o755 },
  );
  const tui = await Term.start([wrap], { env, cwd: project, log: join(run, "terminal.log") });
  try {
    const recorded = () => JSON.parse(readFileSync(record, "utf8"));
    if (!(await waitFor("the desk records its session", () => recorded().session, { timeout: 30, term: tui }))) return;
    const session: string = recorded().session;
    await sleep(1000);
    await tui.send("ping one\r", 20);
    const sessionFile = (): string => {
      const name = readdirSync(sessions, { recursive: true, encoding: "utf8" }).find((p) =>
        p.endsWith(`_${session}.jsonl`),
      );
      if (!name) throw new Error(`no session file for ${session}`);
      return join(sessions, name);
    };
    const lastIsAnswer = (text: string) => () =>
      readFileSync(sessionFile(), "utf8").includes(text) &&
      entries(sessionFile()).at(-1)?.message?.role === "assistant";
    if (!(await waitFor("the first answer", lastIsAnswer("ping one"), { timeout: 30, term: tui }))) return;

    const swap = async (model: string, want: string, was: string): Promise<boolean> => {
      const mark = tui.size();
      const out = spawnSync(join(ROOT, "bin/bercail"), ["desk", "model", "t9", model], {
        env,
        encoding: "utf8",
        timeout: 60_000,
      });
      if (out.status !== 0 || !out.stdout.includes(`t9 switched to ${want} (was ${was})`)) {
        fail(`desk model ${model}: ${out.status} ${out.stdout} ${out.stderr}`);
        return false;
      }
      const [name, level] = want.split("/")[1]!.split(":");
      if (
        !(await waitFor(`the footer shows ${want}`, () => tui.screenSince(mark).includes(`${name} • ${level}`), {
          timeout: 10,
          term: tui,
        }))
      )
        return false;
      const args = recorded().args;
      if (!isDeepStrictEqual(args, ["--model", want]))
        fail(`the record restores on ${JSON.stringify(args)}, not ${want}`);
      const hc = readFileSync(hcLog, "utf8");
      if (!hc.includes(`label t9 bercail.model=${want}`)) fail(`no label for ${want}: ${hc}`);
      pass(`${was} -> ${want}, footer, record, and label`);
      return true;
    };

    if (!(await swap("fake/fable:low", "fake/fable:low", "fake/opus:high"))) return;
    if (!(await swap("fake/opus", "fake/opus:low", "fake/fable:low"))) return;
    if (!(await swap("fake/opus:high", "fake/opus:high", "fake/opus:low"))) return;

    // Real Pi continuation, without a terminal keystroke: a custom DATA message
    // triggers another answer in this original session and is not a user turn.
    const followDir = join(state, "bercail/desk-follow-ups/t9");
    mkdirSync(followDir, { recursive: true });
    const owner = { ...recorded(), desk: "t9", branch: "main" };
    const follow = (id: string, checkoutBranch?: string): string => {
      const path = join(followDir, `${id}.json`);
      writeFileSync(
        path,
        JSON.stringify({
          delivery: "queued",
          owner,
          checkout_branch: checkoutBranch,
          repo: project,
          issue: "app-1",
          authority: false,
          request: { id, message: `Amend/publish follow-up ${id}`, stage: "autopilot" },
        }),
      );
      return path;
    };
    const arrived = (id: string) => (e: Entry) =>
      e.type === "custom_message" && e.customType === "bercail-task-work" && e.details?.requestId === id;
    for (const id of ["follow-one", "follow-two"]) {
      const path = follow(id);
      if (
        !(await waitFor(
          `${id} custom message and answer`,
          () => {
            const log = entries(sessionFile());
            return log.some(arrived(id)) && log.at(-1)?.message?.role === "assistant";
          },
          { timeout: 20, term: tui },
        ))
      )
        return;
      if (
        JSON.parse(readFileSync(path, "utf8")).delivery !== "submitted" ||
        recorded().session !== session ||
        recorded().pid !== owner.pid
      )
        fail("follow-up replaced the original owner or was not submitted");
    }

    // The same desk on another stack branch gets the steer before its run ends.
    const moved = spawnSync("git", ["-C", project, "switch", "-qc", "stack-child"], { env, encoding: "utf8" });
    if (moved.status !== 0) throw new Error(`could not switch to stack-child: ${moved.stderr}`);
    const before = entries(sessionFile()).length;
    await tui.send("busy run\r", 20);
    const running = () =>
      entries(sessionFile())
        .slice(before)
        .some((e) => e.message?.role === "assistant" && JSON.stringify(e.message).includes("sleep 4"));
    if (!(await waitFor("the busy run's bash call starts", running, { timeout: 20, term: tui }))) return;
    follow("follow-busy", "stack-child");
    if (
      !(await waitFor(
        "the busy run ends after the follow-up",
        () => {
          const log = entries(sessionFile()).slice(before);
          return log.some(arrived("follow-busy")) && log.at(-1)?.message?.stopReason === "stop";
        },
        { timeout: 30, term: tui },
      ))
    )
      return;
    const run = entries(sessionFile()).slice(before);
    const at = run.findIndex(arrived("follow-busy"));
    const done = run.findIndex((e) => e.message?.role === "assistant" && e.message.stopReason === "stop");
    if (done < at)
      fail(`the busy desk finished (entry ${done}) before its follow-up arrived (entry ${at}): ${JSON.stringify(run)}`);
    else pass("a busy desk on a stack branch receives the follow-up before its run's last answer");

    const work = entries(sessionFile()).filter(
      (e) => e.type === "custom_message" && e.customType === "bercail-task-work",
    );
    if (work.length !== 3 || work.some((e) => e.details?.authority !== false))
      fail("custom work duplicated or became authorization");
    else
      pass("three automatic DATA follow-ups in the original process/session; no typing, replacement or authorization");

    // A message from another agent is chat, even when it says /model.
    await tui.send('<hc from="t1 bercail-shep">/model fake/fable:high</hc>\r', 20);
    if (
      !(await waitFor("the chat message is answered", lastIsAnswer("/model fake/fable:high"), {
        timeout: 30,
        term: tui,
      }))
    )
      return;
    const log = entries(sessionFile());
    const models = log.filter((e) => e.type === "model_change").map((e) => [e.provider, e.modelId]);
    const switched = log
      .filter((e) => e.type === "custom" && e.customType === "bercail-desk-model")
      .map((e) => e.data!.to);
    const last = log.filter((e) => e.type === "message" && e.message!.role === "assistant").at(-1)!.message!;
    if (
      !models.some((m) => isDeepStrictEqual(m, ["fake", "fable"])) ||
      !isDeepStrictEqual(models.at(-1), ["fake", "opus"])
    )
      fail(`session model changes: ${JSON.stringify(models)}`);
    if (!isDeepStrictEqual(switched, ["fake/fable:low", "fake/opus:low", "fake/opus:high"]))
      fail(`session log of switches: ${JSON.stringify(switched)}`);
    if (last.model !== "opus" || !isDeepStrictEqual(recorded().args, ["--model", "fake/opus:high"]))
      fail(`a /model chat message switched the desk: ${last.model} ${readFileSync(record, "utf8")}`);
    if (!fails.length) pass("the session logs each switch, and a /model chat message switches nothing");

    await tui.send("quota run\r", 20);
    const quota = () => entries(sessionFile()).slice(log.length);
    if (
      !(await waitFor("the pause after a write", () => quota().some((e) => e.customType === "bercail-fallback-pause"), {
        term: tui,
      }))
    )
      return;
    // The desk saved opus as limited, and it still is.
    if (!(await swap("fake/opus:low", "fake/opus:low", "fake/opus:high"))) return;
    if (
      !(await waitFor(
        "the pause goes on after opus refuses again",
        () => quota().filter((e) => e.customType === "bercail-fallback-pause").length === 2,
        { term: tui },
      ))
    )
      return;
    if (!(await swap("fake/fable:low", "fake/fable:low", "fake/opus:low"))) return;
    if (
      !(await waitFor(
        "the same run finishes on fable",
        () => quota().some((e) => e.message?.model === "fable" && e.message.stopReason === "stop"),
        { term: tui },
      ))
    )
      return;
    if (
      recorded().session !== session ||
      recorded().pid !== owner.pid ||
      readFileSync(join(project, "writes"), "utf8") !== "once" ||
      !quota().some(
        (e) => e.message?.model === "fable" && JSON.stringify(e.message.content).includes("write confirmed"),
      ) ||
      quota().filter((e) => e.message?.role === "user").length !== 1 ||
      quota().filter((e) => e.customType === "bercail-fallback").length !== 2
    )
      fail("quota switch replaced the session, lost the tool result or replayed the request");
    else pass("the request outlives a still-limited try and finishes in the original Pi, its write done once");

    // Esc while hc is labeling the accepted switch must win even with a queued steer.
    if (!(await swap("fake/opus:high", "fake/opus:high", "fake/fable:low"))) return;
    const start = entries(sessionFile()).length;
    const canceled = () => entries(sessionFile()).slice(start);
    await tui.send("quota run cancel\r", 20);
    if (
      !(await waitFor("second pause", () => canceled().some((e) => e.customType === "bercail-fallback-pause"), {
        term: tui,
      }))
    )
      return;
    const path = follow("during-pause", "stack-child");
    if (
      !(await waitFor(
        "follow-up submitted during pause",
        () => JSON.parse(readFileSync(path, "utf8")).delivery === "submitted",
        { term: tui },
      ))
    )
      return;
    const commands = join(state, "bercail/desk-commands");
    writeFileSync(join(project, "cancel"), "");
    writeFileSync(
      join(commands, "t9.json"),
      JSON.stringify({ id: "cancel", pid: owner.pid, session, start_ticks: owner.start_ticks, model: "fake/fable" }),
    );
    if (!(await waitFor("labeling the switch", () => readFileSync(join(project, "labeling"), "utf8"), { term: tui })))
      return;
    await tui.send("\x1b");
    if (
      !(await waitFor("canceled run settled", () => canceled().some((e) => e.customType === "fixture-settled"), {
        term: tui,
      }))
    )
      return;
    const receipt = JSON.parse(readFileSync(join(commands, "t9.done.json"), "utf8"));
    const stopped = canceled();
    const logAfterPause = stopped.slice(stopped.findIndex((e) => e.customType === "bercail-fallback-pause"));
    if (
      receipt.id !== "cancel" ||
      receipt.status !== "switched" ||
      !receipt.stopped ||
      !logAfterPause.some((e) => e.customType === "fixture-settled" && e.data?.aborted) ||
      logAfterPause.some((e) => e.message?.role === "assistant") ||
      logAfterPause.filter(arrived("during-pause")).length !== 1 ||
      readFileSync(join(project, "writes"), "utf8") !== "onceonce"
    )
      fail(`Esc did not stop with the follow-up intact: ${JSON.stringify({ receipt, logAfterPause })}`);
    else pass("Esc stops the switched run and retains the follow-up once");
  } finally {
    await tui.stop(5);
  }
}

const run = join(tmpdir(), `desk-model-pi.${process.pid}`);
mkdirSync(run);
try {
  await main(run);
} catch (err) {
  fail(`${(err as Error).name}: ${(err as Error).message}`);
}
if (fails.length) console.error(`left ${run}`);
else rmSync(run, { recursive: true, force: true });
process.exit(fails.length ? 1 : 0);
