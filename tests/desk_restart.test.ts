// bercail desk restart (src/commands/desk.ts): an idle desk's Pi ends and Pi
// starts again on its session in the same terminal. In process with a private
// HOME, stand-ins first on PATH, and the test clock, which a fiber moves past
// each 0.2 s poll at once and past an hc call's time limit only once the call
// has run a second for real. A stand-in hc: while the desk's process lives,
// `get` prints the desk; once it is gone, the shell hc gives a kept terminal.
// `send` logs what was typed and plays the new Pi: it runs in that shell's
// process, and its desk extension writes the record for the same session.
// The /validate case goes through bin/bercail. The desk mod's launcher is in desk_install.test.ts.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { ConfigProvider, Effect, Exit, Fiber, Layer } from "effect";
import * as PlatformError from "effect/PlatformError";
import { TestClock, TestConsole } from "effect/testing";
import deps from "../lib/deps.json" with { type: "json" };
import { die } from "../src/commands/config.ts";
import { atShell, jqRead, piPick, resumeCommand } from "../src/desk/resume.ts";
import { Proc, ProcError, ProcTimeout } from "../src/platform/capabilities.ts";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";
import { isolate, ROOT } from "./shell.ts";

// The stand-ins are sh and bash scripts, the desk's Pi is read from /proc, and the lock is flock's.
const linuxOnly = it.effect.skipIf(process.platform !== "linux");

// The oldest Pi bercail takes.
const MIN = deps.find((dep) => dep.name === "pi")?.min ?? "";

let dir: string;
let work: string;
let lead: string;
let guard: string;
let actor: string;
let helper: string;
let deskExtension: string;
let wrapper: string;
let deskPid: number;
let ticks: string;
const bin = () => join(dir, "bin");
const pathbin = () => join(dir, "pathbin");
const terms = () => join(dir, "terms");
const records = () => join(dir, "state/bercail/desk-sessions");
const record = () => join(records(), "t9.json");
const sent = () => (existsSync(join(terms(), "sent")) ? readFileSync(join(terms(), "sent"), "utf8") : undefined);
const readRecord = () => JSON.parse(readFileSync(record(), "utf8"));
const writeRecord = (change: (r: Record<string, unknown>) => void) => {
  const r = readRecord();
  change(r);
  writeFileSync(record(), JSON.stringify(r));
};

// hc: `get` prints terms/NAME.json while its pid lives, then the shell hc gives
// it (SHELL_NAME and SHELL_ARGV, else bash); HC_HANG makes a get after the first hang; terms/next and terms/next-record
// change the desk or its record at the next get, and terms/next-cmd runs there
// (bash); terms/raw, while it is there, is what every get prints. `send` plays
// the new Pi.
// $ before a brace, which the template would take for its own.
const D = "$";
const HC = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$HC_LOG"
t="$TERMS/$2.json"
case "$1" in
  get)
    [[ -f "$t" ]] || exit 3
    [[ -z "${D}{HC_HANG:-}" ]] || ! grep -q "^get $2" "$HC_LOG.seen" 2>/dev/null || exec sleep 30
    if grep -q "^get $2" "$HC_LOG.seen" 2>/dev/null; then
      [[ ! -f "$TERMS/next" ]] || { jq -c --slurpfile n "$TERMS/next" '. * $n[0]' "$t" >"$t.tmp" && mv "$t.tmp" "$t" && rm "$TERMS/next"; }
      [[ ! -f "$TERMS/next-record" ]] || { jq -c --slurpfile n "$TERMS/next-record" '. * $n[0]' "$RECORDS/$2.json" >"$t.tmp" \
        && mv "$t.tmp" "$RECORDS/$2.json" && rm "$TERMS/next-record"; }
      [[ ! -f "$TERMS/next-cmd" ]] || { bash "$TERMS/next-cmd" && rm "$TERMS/next-cmd"; }
    fi
    printf '%s\n' "$*" >>"$HC_LOG.seen"
    if [[ -f "$TERMS/raw" ]]; then cat "$TERMS/raw"
    elif grep -qs ') [^Z] ' "/proc/$(jq -r .pid "$t")/stat" || [[ "$(jq -r .pid "$t")" == 7777 ]]; then cat "$t"
    elif [[ -f "$TERMS/finished" ]]; then jq -c '.state = "finished" | .reason = "exited"' "$t"
    else
      argv="${D}{SHELL_ARGV:-}"
      [[ -n "$argv" ]] || argv='["/usr/bin/bash"]'
      jq -c --argjson argv "$argv" --arg name "${D}{SHELL_NAME:-bash}" '.pid = 7777 | .status = null | .foreground = {name: $name, pid: 7777, argv: $argv}' "$t" \
        | tee "$t.tmp" && mv "$t.tmp" "$t"
    fi
    ;;
  send)
    printf '%s\n' "$3" >>"$TERMS/sent"
    jq -c '.foreground = {name: "pi", pid: 7777} | .status = {app: "pi", state: "idle"}' "$t" >"$t.tmp" && mv "$t.tmp" "$t"
    [[ ! -f "$TERMS/no-record" ]] || exit 0
    jq -c --arg ticks "${D}{PI_TICKS-55}" --arg file "${D}{PI_FILE:-}" '.pid = 7777 | del(.start_ticks)
      | if $ticks != "" then .start_ticks = $ticks else . end | if $file != "" then .session_file = $file else . end' \
      "$RECORDS/$2.json" >"$RECORDS/$2.tmp" && mv "$RECORDS/$2.tmp" "$RECORDS/$2.json"
    ;;
esac
`;

// A pi that answers --version with VERSION, on stderr as Pi 0.75 does when asked.
const fakePi = (path: string, version: string, stderr = false) =>
  writeFileSync(path, `#!/bin/sh\n[ "$1" != --version ] || echo ${version} ${stderr ? ">&2" : ""}\n`, { mode: 0o755 });

// The desk's Pi: a process of its own, not this one's child. Killed, it is a
// zombie, which kill -0 still finds, until init reaps it: hc's get counts that
// as gone. Its PATH is in its environ, as /proc shows it.
const startPi = (path = `${pathbin()}:/usr/bin:/bin`) => {
  deskPid = Number(
    spawnSync("sh", ["-c", "sleep 300 >/dev/null 2>&1 </dev/null & echo $!"], { encoding: "utf8" }).stdout,
  );
  mkdirSync(join(dir, "proc", String(deskPid)), { recursive: true });
  writeFileSync(join(dir, "proc", String(deskPid), "environ"), `HOME=${dir}/home\0PATH=${path}\0`);
  const stat = readFileSync(`/proc/${deskPid}/stat`, "utf8");
  ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? "";
};

const alive = () => {
  try {
    process.kill(deskPid, 0);
  } catch {
    return false;
  }
  return !/\) Z /.test(readFileSync(`/proc/${deskPid}/stat`, "utf8"));
};

// The desk as hc get prints it, in STATE, with CHANGE made to it.
const desk = (state: string, change: (t: Record<string, any>) => void = () => {}) => {
  const t: Record<string, any> = {
    address: "t9",
    state: "live",
    reason: null,
    keep: true,
    pid: deskPid,
    status: { app: "pi", state },
    foreground: { name: "pi", pid: deskPid },
    labels: {
      "bercail.role": "agent",
      "bercail.space": "sp1",
      "bercail.issue": "app-1",
      "bercail.issue_title": "Fix it",
    },
  };
  change(t);
  writeFileSync(join(terms(), "t9.json"), JSON.stringify(t));
};

const deploy = (name: string, source = "") => {
  const file = join(dirname(lead), "extensions", name);
  writeFileSync(file, source);
  const hash = createHash("sha256").update(source).digest("hex");
  appendFileSync(join(dirname(lead), "../pi.sha256"), `${hash}  extensions/${name}\n`);
  return file;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "desk-restart-"));
  const data = join(dir, "home/.local/share/bercail");
  lead = join(data, "pi/lead.json");
  deskExtension = join(data, "pi-extensions/bercail-desk.ts");
  for (const path of [bin(), terms(), pathbin(), records(), join(data, "pi/extensions"), dirname(deskExtension)]) {
    mkdirSync(path, { recursive: true });
  }
  mkdirSync(join(dir, "run"), { mode: 0o700 });
  wrapper = join(dir, "home/.local/bin/bercail-desk-agent");
  mkdirSync(dirname(wrapper), { recursive: true });
  writeFileSync(wrapper, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  guard = deploy("guard.ts", "export default function guard() {}\n");
  actor = deploy("actor.ts", 'import actor from "./helper.ts";\nexport default actor;\n');
  helper = deploy("helper.ts", "export default function actor() {}\n");
  writeFileSync(deskExtension, "");
  writeFileSync(lead, JSON.stringify(["pi", "--model", "fake/opus:high", "-e", guard]));
  // The pi the desk's own PATH finds, which the shell's may not.
  fakePi(join(pathbin(), "pi"), "99.0.0");
  writeFileSync(join(bin(), "hc"), HC, { mode: 0o755 });
  vi.stubEnv("HOME", join(dir, "home"));
  vi.stubEnv("XDG_STATE_HOME", join(dir, "state"));
  vi.stubEnv("XDG_RUNTIME_DIR", join(dir, "run"));
  vi.stubEnv("PATH", `${bin()}:${dirname(process.execPath)}:/usr/bin:/bin`);
  vi.stubEnv("HC_BIN", join(bin(), "hc"));
  vi.stubEnv("HC_LOG", join(dir, "hc.log"));
  vi.stubEnv("TERMS", terms());
  vi.stubEnv("RECORDS", records());
  vi.stubEnv("BERCAIL_PROC_DIR", join(dir, "proc"));
  vi.stubEnv("BERCAIL_DESK_RESTART_WAIT", "2");
  vi.stubEnv("BERCAIL_DESK_RESTART_HC_WAIT", "1");
  startPi();
  desk("idle");
  work = join(dir, "w");
  mkdirSync(work);
  writeFileSync(join(work, "s1.jsonl"), '{"type":"session","id":"s1"}\n');
  writeFileSync(
    record(),
    JSON.stringify({
      address: "t9",
      session: "s1",
      cwd: work,
      harness: "pi",
      space: "sp1",
      issue: "app-1",
      args: ["--model", "fake/opus:high"],
      pid: deskPid,
      start_ticks: ticks,
      session_file: `${work}/s1.jsonl`,
    }),
  );
});
afterEach(() => {
  try {
    process.kill(deskPid);
  } catch {
    // Ended by the restart.
  }
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it.skipIf(process.platform !== "linux")(
  "evidence /validate left in the old Pi's scratch fails describe check after a restart, saying why and what to do",
  async (ctx) => {
    const { run, env, need, needCompiled } = isolate();
    need(ctx, "git", "jq");
    needCompiled(ctx);
    // Use this file's desk and hc, but keep scratch and the sweep's temp root private.
    Object.assign(env, {
      HOME: join(dir, "home"),
      XDG_STATE_HOME: join(dir, "state"),
      HC_BIN: join(bin(), "hc"),
      HC_LOG: join(dir, "hc.log"),
      BERCAIL_PROC_DIR: join(dir, "proc"),
      BERCAIL_DESK_RESTART_WAIT: "2",
      BERCAIL_DESK_RESTART_HC_WAIT: "1",
    });
    const cli = join(ROOT, "bin/bercail");
    const checked = (...argv: string[]) => {
      const result = run(argv, { cwd: work });
      expect(result.status, result.output).toBe(0);
      return result.output.trimEnd();
    };
    checked(
      "bash",
      "-ec",
      `git init -q
    echo base >file.txt
    git add file.txt
    git -c user.name=test -c user.email=test@example.com commit -qm base
    echo new >>file.txt
    git add file.txt`,
    );
    const tree = checked("git", "write-tree");
    const scratch = checked(cli, "scratch", "dir", String(deskPid));
    writeFileSync(join(scratch, "tests.log"), "ok\n");
    mkdirSync(join(work, ".bercail"));
    writeFileSync(
      join(work, ".bercail/validate.json"),
      JSON.stringify({
        tree,
        checks: [
          { kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: `${scratch}/tests.log: 3 passed` },
        ],
      }),
    );
    writeFileSync(
      join(work, ".bercail/description.md"),
      "---\ntitle: file: add a line\n---\nAdds a line.\n\nValidation: bash tests/run.sh passed.\n",
    );
    checked(cli, "describe", "stamp");
    checked(cli, "describe", "check");
    checked(cli, "desk", "restart", "t9");
    // The sweep keeps a zombie's folder.
    await vi.waitFor(() => expect(existsSync(`/proc/${deskPid}`)).toBe(false), 10_000);
    checked(cli, "scratch", "sweep");
    expect(existsSync(scratch)).toBe(false);
    const result = run([cli, "describe", "check"], { cwd: work });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `fail: the evidence file ${scratch}/tests.log of \`bash tests/run.sh\` does not exist: its per-process scratch folder is gone.`,
    );
    expect(result.output).toContain("including on desk restart. Rerun /validate with logs under .bercail/verify/");
    expect(checked("git", "write-tree")).toBe(tree);
  },
);

// Wake a poll of 0.2 s or less at once. Give each longer sleep a second
// of real time: hc and lslocks can have the same deadline on this clock,
// even seconds apart.
const ticking = Effect.gen(function* () {
  let waiting: { latch: object; since: number } | undefined;
  for (;;) {
    const { timestamp, sleeps } = yield* TestClock.testClockWith((clock) => Effect.sync(() => clock.stateUnsafe()));
    const next = sleeps[0];
    if (next !== undefined) {
      const [at, latch] = next;
      if (at - timestamp <= 200 || (waiting?.latch === latch && Date.now() - waiting.since > 1000)) {
        yield* TestClock.adjust(at - timestamp);
        waiting = undefined;
      } else if (waiting?.latch !== latch) {
        waiting = { latch, since: Date.now() };
      }
    }
    yield* TestClock.withLive(Effect.sleep("5 millis"));
  }
}).pipe(Effect.forkChild);

// The command in this process and the lines this run printed.
const restart = (...words: Array<string>) =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const clock = yield* ticking;
    const exit = yield* Effect.exit(runCli(["desk", "restart", ...words]));
    yield* Fiber.interrupt(clock);
    return {
      ok: Exit.isSuccess(exit),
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

const failed = (line: string) => ({ ok: false, stdout: [], stderr: [`error: ${line}`] });
const NAME = "desk t9 (app-1: Fix it)";
const LATER = "bercail desk restart t9 once it is idle";

linuxOnly("a guarded desk missing actor gets today's extensions before its saved flags and keeps its role", () =>
  Effect.gen(function* () {
    writeFileSync(lead, JSON.stringify(["pi", "--model", "fake/new", "-e", guard, "-e", actor]));
    writeRecord((r) => {
      r.role = "autopilot";
      r.args = ["--model", "fake/old", "-e", guard, "-e", "/mine/guard.ts", "--extension", "/mine/extra.ts"];
    });
    expect(yield* restart("t9")).toEqual({ ok: true, stdout: [`${NAME} restarted on session s1`], stderr: [] });
    expect(sent()).toBe(
      `cd ${work} && TERM=xterm-256color COLORTERM=truecolor exec ${wrapper} --role autopilot ${pathbin()}/pi ` +
        `--session ${work}/s1.jsonl -e ${guard} -e ${actor} --model fake/old -e /mine/guard.ts --extension /mine/extra.ts\n`,
    );
  }),
);

linuxOnly("a plain desk refreshes only managed extensions and keeps its own model", () =>
  Effect.gen(function* () {
    writeFileSync(lead, JSON.stringify(["pi", "--model", "fake/new", "--thinking", "high", "-e", guard, "-e", actor]));
    writeRecord((r) => (r.args = ["--model", "fake/old", "--extension", actor, "-e", "/mine/extra.ts"]));
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain(`--session ${work}/s1.jsonl -e ${guard} -e ${actor} --model fake/old -e /mine/extra.ts\n`);
  }),
);

linuxOnly("restart leaves the transcript's model in charge when no model flag was saved", () =>
  Effect.gen(function* () {
    const file = join(work, "s1.jsonl");
    appendFileSync(file, JSON.stringify({ type: "model_change", provider: "openai", modelId: "gpt-5.2" }) + "\n");
    writeRecord((r) => (r.args = ["-e", "/mine/actor.ts"]));
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain(`--session ${file} -e ${guard} -e /mine/actor.ts\n`);
    expect(sent()).not.toContain("--model");
  }),
);

linuxOnly("restart replaces retired extensions and the bridge pin, not option values or words after --", () =>
  Effect.gen(function* () {
    const old = join(dirname(guard), "old.ts");
    const bridge = "npm:pi-claude-bridge@0.13.4";
    writeFileSync(lead, JSON.stringify(["pi", "--extension", bridge, "-e", guard]));
    desk("idle", (t) => (t.argv = ["/usr/bin/bash"]));
    const keep = ["--name", `--extension=${old}`, "--extension", "file:///mine/actor.ts", "--", "-e", old];
    const aliases = ["-e", `file://${old}`, "-e", old.replace(join(dir, "home"), "~"), "-e", relative(work, old)];
    writeRecord((r) => {
      r.args = ["-e", guard, "-e", "npm:pi-claude-bridge@0.1.0", "--extension", old, ...aliases, ...keep];
    });
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain(`--session ${work}/s1.jsonl -e ${bridge} -e ${guard} ${keep.join(" ")}\n`);
  }),
);

for (const [problem, change] of Object.entries({
  "a review gate": () => writeRecord((r) => (r.args = ["-e", join(dirname(guard), "review.ts")])),
  "a missing guard in the profile": () =>
    writeFileSync(lead, JSON.stringify(["pi", "--name", `--extension=${guard}`, "--", "-e", guard])),
  "a missing guard file": () => rmSync(guard),
  "a missing managed file": () => rmSync(actor),
  "a missing desk wrapper": () => rmSync(wrapper),
  "a missing desk extension": () => rmSync(deskExtension),
  "a guard damaged after deploy": () => writeFileSync(guard, "export default {"),
  "an actor damaged after deploy": () => writeFileSync(actor, "export default {"),
  "an import damaged after deploy": () => writeFileSync(helper, "export default {"),
})) {
  linuxOnly(`${problem} leaves the desk running`, () =>
    Effect.gen(function* () {
      writeFileSync(lead, JSON.stringify(["pi", "-e", guard, "-e", actor]));
      writeRecord((r) => (r.args = ["-e", guard]));
      change();
      expect((yield* restart("t9")).ok).toBe(false);
      expect(alive()).toBe(true);
      expect(sent()).toBeUndefined();
    }),
  );
}

linuxOnly("restart refuses a missing local import even on a mixed profile", () =>
  Effect.gen(function* () {
    const fallback = deploy("fallback.ts", 'import { classifyProviderError } from "./provider-error.ts";\n');
    writeFileSync(lead, JSON.stringify(["pi", "-e", "npm:pi-claude-bridge@0.13.4", "-e", fallback, "-e", guard]));
    writeRecord((r) => (r.args = ["-e", guard]));
    expect(yield* restart("t9")).toEqual(
      failed(`cannot read ${join(dirname(guard), "provider-error.ts")}; run bercail update`),
    );
    expect(alive()).toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly(
  "a GPT-only restart checks the wrapper's quota files before ending Pi and keeps the saved Claude provider",
  () =>
    Effect.gen(function* () {
      const fallback = deploy("fallback.ts");
      writeFileSync(join(dirname(lead), "models"), "gpt_only=true\n");
      writeFileSync(lead, JSON.stringify(["pi", "-e", fallback, "-e", guard]));
      const saved = ["--model", "claude-bridge/opus:high", "-e", "npm:pi-claude-bridge@0.13.4"];
      writeRecord((r) => (r.args = [...saved, "-e", guard]));
      for (const name of ["model-pin.ts", "provider-error.ts"]) {
        const file = join(dirname(guard), name);
        expect(yield* restart("t9")).toEqual(failed(`cannot read ${file}; run bercail update`));
        expect(alive()).toBe(true);
        expect(sent()).toBeUndefined();
        deploy(name);
      }
      expect((yield* restart("t9")).ok).toBe(true);
      expect(sent()).toContain(`-e ${fallback} -e ${guard} ${saved.join(" ")}\n`);
    }),
);

linuxOnly("a line in bash's quoting goes only to a shell that reads it; else the Pi is left running", () =>
  Effect.gen(function* () {
    const shell = (program: string) => desk("idle", (t) => (t.argv = [`/usr/bin/${program}`]));
    const prompt = (text: string) =>
      writeRecord((r) => (r.args = ["--model", "fake/opus:high", "--append-system-prompt", text]));
    const refused = (program: string) =>
      failed(
        `${NAME} is not restarted: its shell (${program}) is not bash, and its resume line is not all plain ASCII words; restart it by hand`,
      );
    // hc started the terminal in fish, which would read $'..' as no word, and %self as its pid.
    shell("fish");
    for (const text of ["Be brief.\nUse English.", "%self"]) {
      prompt(text);
      expect(yield* restart("t9"), text).toEqual(refused("fish"));
      expect(alive(), text).toBe(true);
      expect(sent(), text).toBeUndefined();
    }
    // One whose shell hc does not show is refused alike.
    desk("idle");
    expect(yield* restart("t9")).toEqual(refused("unknown"));
    expect(alive()).toBe(true);
    // In bash, but hc gives a fish once the Pi ends: nothing typed.
    shell("bash");
    vi.stubEnv("SHELL_NAME", "fish");
    vi.stubEnv("SHELL_ARGV", '["/usr/bin/fish"]');
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME}'s Pi ended, but its shell (fish) is not bash, and its resume line is not all plain ASCII words; start it again: /resume session s1`,
      ),
    );
    expect(alive()).toBe(false);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a desk started in bash, in fish by the second look, is refused before the kill", () =>
  Effect.gen(function* () {
    desk("idle", (t) => (t.argv = ["/usr/bin/bash"]));
    writeRecord((r) => (r.args = ["--model", "fake/opus:high", "--append-system-prompt", "%self"]));
    // The first get of this test is the first look; the change shows at the next.
    writeFileSync(join(terms(), "next"), JSON.stringify({ argv: ["/usr/bin/fish"] }));
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME} is not restarted: its shell (fish) is not bash, and its resume line is not all plain ASCII words; restart it by hand`,
      ),
    );
    expect(alive()).toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a line in bash's quoting is typed into a desk hc started as a login bash, and gives back as one", () =>
  Effect.gen(function* () {
    desk("idle", (t) => (t.argv = ["-bash"]));
    vi.stubEnv("SHELL_ARGV", '["-bash"]');
    writeRecord((r) => (r.args = ["--model", "fake/opus:high", "--append-system-prompt", "Be brief.\nUse English."]));
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain("--append-system-prompt $'Be brief.\\nUse English.'");
  }),
);

linuxOnly("a plain line is typed into fish", () =>
  Effect.gen(function* () {
    desk("idle", (t) => (t.argv = ["/usr/bin/fish"]));
    vi.stubEnv("SHELL_NAME", "fish");
    vi.stubEnv("SHELL_ARGV", '["/usr/bin/fish"]');
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain("--model fake/opus:high");
  }),
);

linuxOnly(
  "an idle desk's Pi ends, its shell gets the resume line on the pi its own PATH found, and the new Pi opens the session",
  () =>
    Effect.gen(function* () {
      expect(yield* restart("t9")).toEqual({ ok: true, stdout: [`${NAME} restarted on session s1`], stderr: [] });
      expect(alive(), "the old Pi still runs").toBe(false);
      expect(sent()).toBe(
        `cd ${work} && TERM=xterm-256color COLORTERM=truecolor exec ${wrapper} ${pathbin()}/pi --session ${work}/s1.jsonl -e ${guard} --model fake/opus:high\n`,
      );
      const { pid, session, session_file } = readRecord();
      expect([pid, session, session_file]).toEqual([7777, "s1", `${work}/s1.jsonl`]);
    }),
);

linuxOnly("a desk whose transcript file is gone restarts on its session id", () =>
  Effect.gen(function* () {
    rmSync(join(work, "s1.jsonl"));
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toBe(
      `cd ${work} && TERM=xterm-256color COLORTERM=truecolor exec ${wrapper} ${pathbin()}/pi --session-id s1 -e ${guard} --model fake/opus:high\n`,
    );
  }),
);

linuxOnly("restart refuses a replaced transcript before ending the old Pi", () =>
  Effect.gen(function* () {
    writeFileSync(join(work, "s1.jsonl"), '{"type":"session","id":"other-job"}\n');
    expect(yield* restart("t9")).toEqual(failed(`recorded transcript is not session s1: ${work}/s1.jsonl`));
    expect(alive(), "the old Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a desk extension that writes no replacement record fails the restart after send", () =>
  Effect.gen(function* () {
    writeFileSync(join(terms(), "no-record"), "");
    expect(yield* restart("t9")).toEqual(
      failed(`${NAME} got its resume line, but no new Pi opened its session; hc read t9 shows why`),
    );
    expect(sent()).toContain(`--session ${work}/s1.jsonl`);
    expect(readRecord().pid).toBe(deskPid);
  }),
);

linuxOnly("a Pi that never opens the session after the resume line fails the restart", () =>
  Effect.gen(function* () {
    vi.stubEnv("PI_TICKS", "");
    expect(yield* restart("t9")).toEqual(
      failed(`${NAME} got its resume line, but no new Pi opened its session; hc read t9 shows why`),
    );
  }),
);

linuxOnly("a Pi that opens another file for a session already written fails the restart", () =>
  Effect.gen(function* () {
    vi.stubEnv("PI_FILE", "/s/other.jsonl");
    expect(yield* restart("t9")).toEqual(
      failed(`${NAME} got its resume line, but no new Pi opened its session; hc read t9 shows why`),
    );
  }),
);

linuxOnly("a working, blocked or unknown desk is refused, and nothing is ended or typed", () =>
  Effect.gen(function* () {
    for (const state of ["working", "blocked", "unknown"]) {
      desk(state);
      expect(yield* restart("t9")).toEqual(failed(`${NAME} is not restarted: it is ${state}; ${LATER}`));
    }
    // No status at all reads as unknown too.
    desk("idle", (t) => delete t.status);
    expect(yield* restart("t9")).toEqual(failed(`${NAME} is not restarted: it is unknown; ${LATER}`));
    expect(alive(), "a refused desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly(
  "a terminal that is no live desk, a background Shep, one hc does not keep, and a record of another process are refused",
  () =>
    Effect.gen(function* () {
      const refused = (why: string) => failed(`${NAME} is not restarted: ${why}`);
      desk("idle", (t) => (t.labels["bercail.role"] = "bstack-builder"));
      expect(yield* restart("t9")).toEqual(refused("it is not a live desk (label bercail.role=agent)"));
      desk("idle", (t) => (t.labels["bercail.shep"] = "bg"));
      expect(yield* restart("t9")).toEqual(
        refused("it is a background Shep: let it report, then start a new one with bercail shep bg"),
      );
      desk("idle", (t) => (t.keep = false));
      expect(yield* restart("t9")).toEqual(refused("hc does not keep it, so ending its Pi would end the desk"));
      desk("idle");
      const kept = readFileSync(record(), "utf8");
      const other = refused("its desk record does not name the Pi running there");
      writeRecord((r) => (r.pid = 1));
      expect(yield* restart("t9"), "another pid").toEqual(other);
      // The same pid, started at another time: a process that took over a dead one's pid.
      writeFileSync(record(), kept);
      writeRecord((r) => (r.start_ticks = "1"));
      expect(yield* restart("t9"), "another start").toEqual(other);
      // The pid as text is not the number hc gives.
      writeFileSync(record(), kept);
      writeRecord((r) => (r.pid = String(deskPid)));
      expect(yield* restart("t9"), "pid as text").toEqual(other);
      // A pid a double would round to the desk's own names another process, as jq's == said.
      writeFileSync(record(), kept.replace(`"pid":${deskPid}`, `"pid":${deskPid}.000000000000000000001`));
      expect(readFileSync(record(), "utf8")).toContain(".000000000000000000001");
      expect(yield* restart("t9"), "pid past a double").toEqual(other);
      writeFileSync(record(), kept);
      writeRecord((r) => (r.space = "sp2"));
      expect(yield* restart("t9"), "another space").toEqual(other);
      // A space or session written as a number names none: as doubles, two spaces past
      // 2^53 compare equal, and so would a session and another one's transcript.
      desk("idle", (t) => (t.labels["bercail.space"] = "SPACE"));
      const term = join(terms(), "t9.json");
      writeFileSync(term, readFileSync(term, "utf8").replace('"SPACE"', "9007199254740993"));
      writeFileSync(record(), kept.replace('"space":"sp1"', '"space":9007199254740992'));
      expect(readFileSync(record(), "utf8"), "the fixture").toContain('"space":9007199254740992');
      expect(yield* restart("t9"), "a numeric space").toEqual(other);
      desk("idle");
      writeFileSync(join(work, "s1.jsonl"), '{"type":"session","id":"9007199254740992"}\n');
      writeFileSync(record(), kept.replace('"session":"s1"', '"session":9007199254740993'));
      expect(readFileSync(record(), "utf8"), "the fixture").toContain('"session":9007199254740993');
      expect(yield* restart("t9"), "a numeric session").toEqual(other);
      writeFileSync(join(work, "s1.jsonl"), '{"type":"session","id":"s1"}\n');
      // A number past a double's range is a field that is there, not one that is missing.
      writeFileSync(record(), kept.replace(`"start_ticks":"${ticks}"`, '"start_ticks":1e400'));
      expect(readFileSync(record(), "utf8"), "the fixture").toContain('"start_ticks":1e400');
      expect(yield* restart("t9"), "start ticks past a double's range").toEqual(other);
      writeFileSync(record(), kept.replace('"args":["--model"', '"args":[1e400,"--model"'));
      expect(readFileSync(record(), "utf8"), "the fixture").toContain('"args":[1e400,');
      expect(yield* restart("t9"), "args past a double's range").toEqual(other);
      // A folder that is no text names no folder.
      writeFileSync(record(), kept.replace(`"cwd":${JSON.stringify(work)}`, '"cwd":42'));
      expect(readFileSync(record(), "utf8"), "the fixture").toContain('"cwd":42');
      expect(yield* restart("t9"), "a numeric folder").toEqual(other);
      writeFileSync(record(), kept);
      // An address hc gives as a number could round to another desk's: nothing is asked of its files.
      desk("idle", (t) => (t.address = "ADDRESS"));
      const term9 = join(terms(), "t9.json");
      writeFileSync(term9, readFileSync(term9, "utf8").replace('"ADDRESS"', "9007199254740993"));
      expect(yield* restart("t9"), "a numeric address").toEqual({ ok: false, stdout: [], stderr: [] });
      desk("idle");
      expect(alive(), "a refused desk's Pi was ended").toBe(true);
      expect(yield* restart("t8")).toEqual(failed("no live terminal t8 (hc ls lists them)"));
    }),
);

linuxOnly(
  "a resume line or a file too long to pass one argument, a folder named with a line break at its end, or another address at the second look is left alone",
  () =>
    Effect.gen(function* () {
      const kept = readFileSync(record(), "utf8");
      const tooLong = failed(`${NAME} is not restarted: its resume line is too long to type; restart it by hand`);
      const tooBig = failed(
        `${NAME} is not restarted: its desk record, model switch or runtime report is too long to check; restart it by hand`,
      );
      // A short record whose line grows past Linux's 128 KiB once %q quotes it: the send
      // would fail after the kill.
      writeRecord((r) => (r.args = ["--model", "fake/opus:high", "--append-system-prompt", " ".repeat(70_000)]));
      expect(Buffer.byteLength(readFileSync(record(), "utf8")), "the record is short").toBeLessThan(100_000);
      expect(yield* restart("t9"), "a long line").toEqual(tooLong);
      // A record past it that the line never carries, by bytes as jq -c writes it
      // (a DEL is six): bash's jq never ran.
      writeFileSync(record(), kept);
      writeRecord((r) => (r.note = "x".repeat(140_000)));
      expect(yield* restart("t9"), "a long record").toEqual(tooBig);
      writeFileSync(record(), kept);
      writeRecord((r) => (r.note = "\u007f".repeat(23_000)));
      expect(Buffer.byteLength(readFileSync(record(), "utf8")), "short as written").toBeLessThan(100_000);
      expect(yield* restart("t9"), "DELs jq -c writes long").toEqual(tooBig);
      // A model switch for another Pi is passed to jq too.
      writeFileSync(record(), kept);
      mkdirSync(join(dir, "state/bercail/desk-commands"), { recursive: true });
      writeFileSync(
        join(dir, "state/bercail/desk-commands/t9.json"),
        JSON.stringify({ pid: 1, model: "x".repeat(140_000) }),
      );
      expect(yield* restart("t9"), "a long model switch").toEqual(tooBig);
      rmSync(join(dir, "state/bercail/desk-commands/t9.json"));
      // $( ) dropped the line break bash read the folder through, so it checked another name.
      const folder = join(dir, "w2\n");
      mkdirSync(folder);
      writeFileSync(record(), kept);
      writeRecord((r) => (r.cwd = folder));
      expect(yield* restart("t9")).toEqual(
        failed(`${NAME} is not restarted: its desk record does not name the Pi running there`),
      );
      // The second look names another terminal: its files were never the ones checked.
      writeFileSync(record(), kept);
      desk("idle");
      writeFileSync(join(dir, "hc.log.seen"), "");
      writeFileSync(join(terms(), "next"), '{"address": "t8"}');
      expect(yield* restart("t9")).toEqual({ ok: false, stdout: [], stderr: [] });
      expect(alive(), "the desk's Pi was ended").toBe(true);
      expect(sent()).toBeUndefined();
    }),
);

linuxOnly("a desk that started a turn or switched session after the first look is left alone", () =>
  Effect.gen(function* () {
    writeFileSync(join(terms(), "next"), '{"status": {"state": "working"}}');
    expect(yield* restart("t9")).toEqual(failed(`${NAME} is not restarted: it is working; ${LATER}`));
    desk("idle");
    writeFileSync(join(dir, "hc.log.seen"), "");
    writeFileSync(join(terms(), "next-record"), '{"session": "s2", "session_file": "/s/s2.jsonl"}');
    expect(yield* restart("t9")).toEqual(
      failed(`${NAME} is not restarted: its Pi or session changed since bercail first looked`),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly(
  "a desk with a follow-up or model switch waiting, text not sent yet, or messages queued in Pi is left alone",
  () =>
    Effect.gen(function* () {
      const state = join(dir, "state/bercail");
      const ups = join(state, "desk-follow-ups/t9");
      const runtime = join(state, "runtime", `${deskPid}.json`);
      for (const path of [ups, join(state, "runtime"), join(state, "desk-commands")]) {
        mkdirSync(path, { recursive: true });
      }
      const refused = (why: string) => failed(`${NAME} is not restarted: ${why}`);
      writeFileSync(join(ups, "1.json"), '{"delivery": "queued"}');
      expect(yield* restart("t9"), "follow-up").toEqual(refused(`a follow-up waits for its Pi; ${LATER}`));
      writeFileSync(join(ups, "0.json"), "not json");
      expect(yield* restart("t9"), "unreadable").toEqual(refused("its follow-ups cannot be read"));
      writeFileSync(join(ups, "0.json"), "[]");
      expect(yield* restart("t9"), "not an object").toEqual(refused("its follow-ups cannot be read"));
      rmSync(join(ups, "0.json"));
      chmodSync(ups, 0o000);
      const unlistable = yield* restart("t9");
      chmodSync(ups, 0o755);
      expect(unlistable, "unlistable").toEqual(refused("its follow-ups cannot be read"));
      writeFileSync(join(ups, "1.json"), '{"delivery": "submitted"}');
      writeFileSync(
        join(state, "desk-commands/t9.json"),
        JSON.stringify({ id: "m1", pid: deskPid, model: "fake/fable" }),
      );
      expect(yield* restart("t9"), "model").toEqual(refused(`a model switch waits for its Pi; ${LATER}`));
      rmSync(join(state, "desk-commands/t9.json"));
      const report = (fields: Record<string, unknown>) =>
        writeFileSync(
          runtime,
          JSON.stringify({ pid: deskPid, start_ticks: ticks, idle: true, pending: false, draft: false, ...fields }),
        );
      report({ draft: true });
      expect(yield* restart("t9"), "draft").toEqual(refused("its editor holds text not sent yet"));
      report({ pending: true });
      expect(yield* restart("t9"), "pending").toEqual(refused(`Pi has messages queued; ${LATER}`));
      report({ idle: false });
      expect(yield* restart("t9"), "not idle").toEqual(refused(`Pi has messages queued; ${LATER}`));
      // A report of another Pi, or of this pid started at another time, says nothing.
      report({ draft: true, start_ticks: "1" });
      expect(alive(), "the desk's Pi was ended").toBe(true);
      expect(sent()).toBeUndefined();
      expect((yield* restart("t9")).ok, "a report of another start").toBe(true);
    }),
);

// A safety file jq would not read as one JSON text is never read as absent:
// jq -s failed on it (follow-ups), or --argjson took two values and stopped
// bash, or (a file jq stopped on) bash read no model switch or report. Each is
// refused, at the first look and at the second, just before the kill.
linuxOnly("a follow-up, model switch or runtime report jq would not read is refused at either look", () =>
  Effect.gen(function* () {
    const state = join(dir, "state/bercail");
    const ups = join(state, "desk-follow-ups/t9");
    const model = join(state, "desk-commands/t9.json");
    const runtime = join(state, "runtime", `${deskPid}.json`);
    for (const path of [ups, dirname(model), dirname(runtime)]) {
      mkdirSync(path, { recursive: true });
    }
    const switchTo = JSON.stringify({ id: "m1", pid: deskPid, model: "fake/fable" });
    const report = JSON.stringify({ pid: deskPid, start_ticks: ticks, idle: true, pending: false, draft: false });
    const cases: Array<[string, string, string, string]> = [
      ["a follow-up of a vertical tab", join(ups, "1.json"), "\v", "its follow-ups cannot be read"],
      [
        "two follow-ups in one file",
        join(ups, "1.json"),
        '{"delivery":"sent"}\n{"delivery":"sent"}',
        "its follow-ups cannot be read",
      ],
      [
        "a follow-up with a lone surrogate",
        join(ups, "1.json"),
        '{"delivery":"\\ud800"}',
        "its follow-ups cannot be read",
      ],
      ["two model switches", model, `${switchTo}\n${switchTo}\n`, "its model switch cannot be read"],
      ["a number, then a model switch", model, `1 ${switchTo}`, "its model switch cannot be read"],
      ["a cut-off model switch", model, switchTo.slice(0, -1), "its model switch cannot be read"],
      ["a model switch of a vertical tab", model, "\v", "its model switch cannot be read"],
      ["two runtime reports", runtime, `${report}\n${report}\n`, "its runtime report cannot be read"],
      ["a cut-off runtime report", runtime, report.slice(0, -1), "its runtime report cannot be read"],
    ];
    for (const [what, path, body, why] of cases) {
      writeFileSync(path, body);
      expect(yield* restart("t9"), `${what}, first look`).toEqual(failed(`${NAME} is not restarted: ${why}`));
      rmSync(path);
      rmSync(join(dir, "hc.log.seen"), { force: true });
      writeFileSync(join(dir, "body"), body);
      writeFileSync(join(terms(), "next-cmd"), `cp ${join(dir, "body")} ${path}\n`);
      expect(yield* restart("t9"), `${what}, second look`).toEqual(failed(`${NAME} is not restarted: ${why}`));
      rmSync(path);
      rmSync(join(dir, "hc.log.seen"), { force: true });
    }
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
    // Empty, or only jq's whitespace: nothing waits, as for no file at all.
    writeFileSync(model, " \t\r\n");
    writeFileSync(runtime, "");
    writeFileSync(join(ups, "1.json"), "\n");
    expect((yield* restart("t9")).ok, "empty files").toBe(true);
  }),
);

// A follow-up file the listing named and jq -s then could not open failed
// bash's count; a folder it cannot list or search is unreadable too.
linuxOnly("a follow-up listed but not opened, or a folder that cannot be listed, is refused at either look", () =>
  Effect.gen(function* () {
    const ups = join(dir, "state/bercail/desk-follow-ups/t9");
    const refused = failed(`${NAME} is not restarted: its follow-ups cannot be read`);
    const again = () => {
      rmSync(join(dir, "hc.log.seen"), { force: true });
      rmSync(join(terms(), "next-cmd"), { force: true });
    };
    mkdirSync(ups, { recursive: true });
    writeFileSync(join(ups, "0.json"), "{}");
    symlinkSync(join(dir, "gone.json"), join(ups, "1.json"));
    expect(yield* restart("t9"), "a dangling link, first look").toEqual(refused);
    again();
    rmSync(ups, { recursive: true });
    writeFileSync(
      join(terms(), "next-cmd"),
      `mkdir -p ${ups} && printf '{}' >${ups}/0.json && ln -s ${dir}/gone.json ${ups}/1.json\n`,
    );
    expect(yield* restart("t9"), "a dangling link, second look").toEqual(refused);
    again();
    rmSync(join(ups, "1.json"));
    chmodSync(ups, 0o000);
    const first = yield* restart("t9");
    chmodSync(ups, 0o755);
    again();
    writeFileSync(join(terms(), "next-cmd"), `chmod 000 ${ups}\n`);
    const second = yield* restart("t9");
    chmodSync(ups, 0o755);
    again();
    expect(first, "unlistable, first look").toEqual(refused);
    expect(second, "unlistable, second look").toEqual(refused);
    // Two names whose bytes differ, one not UTF-8: decoded, they would read as one
    // file, and the queued one need not be the one opened.
    writeFileSync(Buffer.concat([Buffer.from(`${ups}/`), Buffer.from([0xef, 0xbf, 0xbd]), Buffer.from(".json")]), "{}");
    writeFileSync(
      Buffer.concat([Buffer.from(`${ups}/`), Buffer.from([0xfe]), Buffer.from(".json")]),
      '{"delivery":"queued"}',
    );
    expect(yield* restart("t9"), "a name that is not UTF-8").toEqual(refused);
    rmSync(ups, { recursive: true });
    mkdirSync(ups);
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
    // No folder at all: nothing waits.
    rmSync(ups, { recursive: true });
    expect((yield* restart("t9")).ok, "no folder").toBe(true);
  }),
);

// hc's text is read whole, as jq reads it, at each look: bash's jq -r .address
// stopped on what jq stops on, before anything was ended. The pid counts as
// bash's jq -r .pid printed it, which _desk_start_ticks took only as digits;
// 4.2e1, which jq printed as 42, is refused too.
linuxOnly("a terminal jq would not read, or a pid not written as digits, is refused at either look", () =>
  Effect.gen(function* () {
    const shown = readFileSync(join(terms(), "t9.json"), "utf8");
    const pid = `"pid":${deskPid}`;
    const silent = { ok: false, stdout: [], stderr: [] };
    const other = failed(`${NAME} is not restarted: its desk record does not name the Pi running there`);
    const cases: Array<[string, string, unknown, unknown]> = [
      ["a lone surrogate", shown.replace(/}$/, ',"note":"\\ud800"}'), silent, deskPid],
      ["two terminals", `${shown}\n${shown}`, silent, deskPid],
      ["nothing", "", silent, deskPid],
      ["a pid of 42.0", shown.replace(pid, `"pid":${deskPid}.0`), other, deskPid],
      ["a pid of 4.2e1", shown.replace(pid, `"pid":${deskPid / 10}e1`), other, deskPid],
      ["a pid as text, the record's too", shown.replace(pid, `"pid":"${deskPid}"`), other, String(deskPid)],
    ];
    const again = () => {
      rmSync(join(terms(), "raw"), { force: true });
      rmSync(join(terms(), "next-cmd"), { force: true });
      rmSync(join(dir, "hc.log.seen"), { force: true });
    };
    for (const [what, body, refused, recorded] of cases) {
      expect(body, what).not.toBe(shown);
      writeRecord((r) => (r.pid = recorded));
      writeFileSync(join(terms(), "raw"), body);
      expect(yield* restart("t9"), `${what}, first look`).toEqual(refused);
      again();
      writeFileSync(join(dir, "body"), body);
      writeFileSync(join(terms(), "next-cmd"), `cp ${join(dir, "body")} ${join(terms(), "raw")}\n`);
      expect(yield* restart("t9"), `${what}, second look`).toEqual(refused);
      again();
    }
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
    writeRecord((r) => (r.pid = deskPid));
    expect((yield* restart("t9")).ok, "the desk as hc wrote it").toBe(true);
  }),
);

linuxOnly("a lead.json that is not one list leaves even a guarded desk running", () =>
  Effect.gen(function* () {
    for (const body of ['["pi","--model","fake/opus:high","\\ud800"]', '["pi"]\n["pi"]', "", "{}"]) {
      writeFileSync(lead, body);
      expect(yield* restart("t9"), JSON.stringify(body)).toEqual(
        failed(`${lead} or a desk record's flags cannot be read`),
      );
    }
    writeRecord((r) => (r.args = ["-e", guard]));
    expect(yield* restart("t9"), "guarded").toEqual(failed(`${lead} or a desk record's flags cannot be read`));
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a lead.json that is a FIFO is not waited on, even for a guarded desk", () =>
  Effect.gen(function* () {
    rmSync(lead);
    expect(spawnSync("mkfifo", [lead]).status).toBe(0);
    expect(yield* restart("t9"), "unguarded").toEqual(failed(`${lead} or a desk record's flags cannot be read`));
    writeRecord((r) => (r.args = ["-e", guard]));
    expect(yield* restart("t9"), "guarded").toEqual(failed(`${lead} or a desk record's flags cannot be read`));
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a record that changed only past a double's precision between the looks is left alone", () =>
  Effect.gen(function* () {
    writeFileSync(record(), readFileSync(record(), "utf8").replace(/}$/, ',"n":9007199254740992}'));
    writeFileSync(join(terms(), "next-cmd"), `sed -i s/9007199254740992/9007199254740993/ ${record()}\n`);
    expect(yield* restart("t9")).toEqual(
      failed(`${NAME} is not restarted: its Pi or session changed since bercail first looked`),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a pi that names an old version on stderr before a new one on stdout is old: one stream, as 2>&1", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "0.75.5");
    writeFileSync(join(dir, "mixed"), "#!/bin/sh\necho 0.1.0 >&2\necho 99.0.0\n", { mode: 0o755 });
    writeRecord((r) => (r.pi = `${dir}/mixed`));
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME} is not restarted: its pi ${dir}/mixed is Pi 0.1.0, older than the ${MIN} bercail needs, and bercail's pi ${bin()}/pi is Pi 0.75.5, older than the ${MIN} bercail needs; put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`,
      ),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

// bash had no budget for --version; one that prints past 64 KiB is refused as
// one that fails on it, whatever version came first.
linuxOnly("a pi whose --version prints past 64 KiB fails on it", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "0.75.5");
    writeFileSync(join(dir, "loud"), "#!/bin/sh\necho 99.0.0\nhead -c 70000 /dev/zero | tr '\\0' x\n", { mode: 0o755 });
    writeRecord((r) => (r.pi = `${dir}/loud`));
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME} is not restarted: its pi ${dir}/loud printed more than 64 KiB on --version, and bercail's pi ${bin()}/pi is Pi 0.75.5, older than the ${MIN} bercail needs; put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`,
      ),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

// 1 MiB, its newline aside: far past any session header Pi writes.
linuxOnly("a transcript's first line may run to 1 MiB and no further", () =>
  Effect.gen(function* () {
    const header = '{"type":"session","id":"s1"}';
    const line = (size: number) => `${header.padEnd(size, " ")}\n{"type":"message"}\n`;
    writeFileSync(join(work, "s1.jsonl"), line(2 ** 20 + 1));
    expect(yield* restart("t9"), "1 MiB and a byte").toEqual(
      failed(`recorded transcript is not session s1: ${work}/s1.jsonl`),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    writeFileSync(join(work, "s1.jsonl"), line(2 ** 20));
    expect((yield* restart("t9")).ok, "1 MiB").toBe(true);
    expect(sent()).toContain(` --session ${work}/s1.jsonl `);
  }),
);

linuxOnly("a long transcript is checked by its first line alone", () =>
  Effect.gen(function* () {
    // 2 GiB, sparse: past what one read of the whole file takes.
    truncateSync(join(work, "s1.jsonl"), 2 ** 31);
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain(` --session ${work}/s1.jsonl `);
  }),
);

linuxOnly("a core that stops answering after the first look leaves the desk alone, and does not hang", () =>
  Effect.gen(function* () {
    vi.stubEnv("HC_HANG", "1");
    const start = Date.now();
    expect(yield* restart("t9")).toEqual(failed(`hc did not answer; ${NAME} is left alone`));
    expect(Date.now() - start, "waited on hc").toBeLessThan(10_000);
    expect(alive(), "the desk's Pi was ended").toBe(true);
  }),
);

linuxOnly("a desk whose flags hold an API key is left alone, and the key is never sent or shown", () =>
  Effect.gen(function* () {
    for (const flag of [["--api-key", "sk-test-sentinel"], ["--api-key=sk-test-sentinel"]]) {
      writeRecord((r) => (r.args = ["--model", "fake/opus:high", ...flag]));
      const result = yield* restart("t9");
      expect(result, flag.join(" ")).toEqual(
        failed(
          `${NAME} is not restarted: its flags hold an API key, which the resume line would pass to hc; restart it by hand`,
        ),
      );
    }
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a flag that holds a NUL is refused before the old Pi is ended: it is never typed split in two", () =>
  Effect.gen(function* () {
    writeRecord((r) => (r.args = ["--model", "fake/opus:high", "--name", "first\0second"]));
    expect(yield* restart("t9")).toEqual(
      failed("a word of its resume line holds a NUL, which no argument can carry; start it by hand"),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a terminal that finished instead of getting a shell fails with the steps to start it again", () =>
  Effect.gen(function* () {
    writeFileSync(join(terms(), "finished"), "");
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME}'s Pi ended, but hc gave it no shell; start it again: Ctrl+Shift+A in its space, then /resume session s1`,
      ),
    );
    expect(sent()).toBeUndefined();
  }),
);

// Herdr 0.1.23 drops the resume report of a Pi ended by SIGKILL, but a bash
// that runs its resume launcher (or any command) is not a shell to type into.
linuxOnly(
  "a shell that runs Herdr's resume launcher, a command, or that hc gives no argv for, gets no resume line",
  () =>
    Effect.gen(function* () {
      vi.stubEnv("BERCAIL_DESK_RESTART_WAIT", "1");
      for (const argv of [
        ["/usr/bin/bash", "-ic", 'exec "$1" __resume "$2" --first', "/usr/bin/bash", "/h", "/f"],
        ["bash", "-c", "sleep 9"],
        ["-bash", "-lic", "x"],
        ["bash", "/s/script.sh"],
        [],
      ]) {
        // Each round ends a Pi: start another, and point the desk and its record at it.
        try {
          process.kill(deskPid);
        } catch {
          // The last round's restart ended it.
        }
        rmSync(join(dir, "hc.log.seen"), { force: true });
        startPi();
        desk("idle");
        writeRecord((r) => Object.assign(r, { pid: deskPid, start_ticks: ticks, pi: `${pathbin()}/pi` }));
        vi.stubEnv("SHELL_ARGV", JSON.stringify(argv));
        const result = yield* restart("t9");
        expect(result.stderr[0], JSON.stringify(argv)).toMatch(/hc gave it no shell/);
        expect(sent(), JSON.stringify(argv)).toBeUndefined();
      }
    }),
);

linuxOnly("a login shell hc gives is a shell to type into", () =>
  Effect.gen(function* () {
    vi.stubEnv("SHELL_ARGV", '["-bash"]');
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent(), "nothing typed").toMatch(/^cd /);
  }),
);

linuxOnly("a desk whose own pi is too old restarts on bercail's pi, and says so", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "99.0.0");
    fakePi(join(pathbin(), "pi"), "0.75.5", true);
    expect(yield* restart("t9")).toEqual({
      ok: true,
      stdout: [`${NAME} restarted on session s1`],
      stderr: [
        `warning: ${NAME}: its pi ${pathbin()}/pi is Pi 0.75.5, older than the ${MIN} bercail needs; starting ${bin()}/pi instead`,
      ],
    });
    expect(sent()).toContain(` exec ${wrapper} ${bin()}/pi --session ${work}/s1.jsonl `);
  }),
);

linuxOnly("a desk whose recorded pi is gone restarts on bercail's pi, not another its PATH finds", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "99.0.0");
    writeRecord((r) => (r.pi = `${dir}/gone/pi`));
    expect((yield* restart("t9")).stderr).toEqual([
      `warning: ${NAME}: its pi ${dir}/gone/pi is gone; starting ${bin()}/pi instead`,
    ]);
    expect(sent()).toContain(` exec ${wrapper} ${bin()}/pi --session ${work}/s1.jsonl `);
  }),
);

linuxOnly("a desk whose own pi and bercail's will not do is left running, and nothing is typed", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "0.75.5");
    // A pi that fails on --version, though its error names a version.
    writeFileSync(join(pathbin(), "pi"), '#!/bin/sh\necho "node 22.22.3 cannot load it" >&2\nexit 42\n');
    const setup = "put Pi " + MIN + " or newer first on PATH (bercail bstack setup installs it)";
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME} is not restarted: its pi ${pathbin()}/pi exited with code 42 on --version, and bercail's pi ${bin()}/pi is Pi 0.75.5, older than the ${MIN} bercail needs; ${setup}`,
      ),
    );
    // None: the folder its PATH named was removed, as mise removes an old install.
    rmSync(join(pathbin(), "pi"));
    writeFileSync(join(dir, "proc", String(deskPid), "environ"), `PATH=${pathbin()}\0`);
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME} is not restarted: its record names no pi, and the PATH its Pi started with finds none, and bercail's pi ${bin()}/pi is Pi 0.75.5, older than the ${MIN} bercail needs; ${setup}`,
      ),
    );
    // No environ to read: the same.
    rmSync(join(dir, "proc", String(deskPid), "environ"));
    expect((yield* restart("t9")).stderr[0]).toMatch(
      /its record names no pi, and the PATH its Pi started with finds none, /,
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a relative PATH entry of the desk's finds its pi from the desk's folder", () =>
  Effect.gen(function* () {
    mkdirSync(join(work, "relbin"));
    fakePi(join(work, "relbin/pi"), "99.0.0");
    writeFileSync(join(dir, "proc", String(deskPid), "environ"), "PATH=relbin:/usr/bin:/bin\0");
    expect((yield* restart("t9")).ok).toBe(true);
    expect(sent()).toContain(` exec ${wrapper} ${work}/relbin/pi --session ${work}/s1.jsonl `);
  }),
);

linuxOnly("a pi that answers by folder is asked in the desk's folder", () =>
  Effect.gen(function* () {
    fakePi(join(bin(), "pi"), "0.75.5");
    // A shim, as mise's: the folder picks the Pi. The desk's folder pins an old one.
    writeFileSync(join(dir, "shim"), "#!/bin/sh\nif [ -e .old-pi ]; then echo 0.75.5; else echo 99.0.0; fi\n", {
      mode: 0o755,
    });
    writeFileSync(join(work, ".old-pi"), "");
    writeRecord((r) => (r.pi = `${dir}/shim`));
    expect((yield* restart("t9")).stderr[0]).toMatch(
      `is not restarted: its pi ${dir}/shim is Pi 0.75.5, older than the ${MIN} bercail needs, and bercail's pi`,
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("restart waits out a short holder of the restore lock and resumes the desk", () =>
  Effect.gen(function* () {
    // Hold the private lock until Linux queues restart's real flock behind us.
    writeFileSync(
      join(bin(), "flock"),
      `#!/bin/bash
PATH=/usr/bin:/bin
exec 9>"$XDG_RUNTIME_DIR/bercail-desk-restore.lock"
flock -n 9 || exit 1
flock "$@" 9>&- &
pid=$!
while (( SECONDS < 5 )) && kill -0 "$pid" 2>/dev/null; do
  if grep -Eq -- "-> FLOCK +ADVISORY +WRITE +$pid " /proc/locks; then
    : >"$TERMS/waited"
    break
  fi
done
exec 9>&-
wait "$pid"
`,
      { mode: 0o755 },
    );
    expect(yield* restart("t9")).toEqual({ ok: true, stdout: [`${NAME} restarted on session s1`], stderr: [] });
    expect(existsSync(join(terms(), "waited")), "restart never waited for the lock").toBe(true);
    expect(readRecord().pid).toBe(7777);
  }),
);

const restoreLock = () => join(dir, "run/bercail-desk-restore.lock");

linuxOnly("restart names the lock holder, not a waiter or a restore, and nothing is ended or typed", () =>
  Effect.gen(function* () {
    // The lock file bash's restore held, held as it held it: flock -n on its own fd.
    const holder = spawn(
      "bash",
      ["-c", 'exec 9>"$1" && flock -n 9 && echo held && exec sleep 30', "_", restoreLock()],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    yield* Effect.promise(() => new Promise((resolve) => holder.stdout.once("data", resolve)));
    const held = { type: "FLOCK", mode: "WRITE", path: restoreLock(), pid: holder.pid, command: "sleep" };
    const locks = [{ ...held, path: `${restoreLock()}.other`, pid: 12 }, { ...held, mode: "WRITE*", pid: 13 }, held];
    writeFileSync(join(bin(), "lslocks"), '#!/bin/sh\ncat "$TERMS/locks"\n', { mode: 0o755 });
    writeFileSync(join(terms(), "locks"), JSON.stringify({ locks }));
    const result = yield* restart("t9");
    holder.kill();
    expect(result).toEqual(
      failed(`${NAME} is not restarted: sleep (pid ${holder.pid}) holds ${restoreLock()}; try again when it ends`),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("restart names the other desk command even through a runtime directory symlink", () =>
  Effect.gen(function* () {
    const runtime = join(dir, "alias");
    symlinkSync(join(dir, "run"), runtime);
    vi.stubEnv("XDG_RUNTIME_DIR", runtime);
    writeFileSync(join(bin(), "flock"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(join(bin(), "lslocks"), '#!/bin/sh\ncat "$TERMS/locks"\n', { mode: 0o755 });
    const held = { type: "FLOCK", mode: "WRITE", path: restoreLock(), pid: 42, command: "node" };
    writeFileSync(join(terms(), "locks"), JSON.stringify({ locks: [held] }));
    mkdirSync(join(dir, "proc/42"));
    for (const [argv, command] of [
      ["restart\0t8", "desk restart t8"],
      ["restore", "desk restore"],
      ["restart\0--\0t8", "desk restart t8"],
      ["restore\0--", "desk restore"],
    ]) {
      writeFileSync(join(dir, "proc/42/cmdline"), `node\0/private/bercail.mjs\0desk\0${argv}\0`);
      expect(yield* restart("t9")).toEqual(
        failed(
          `${NAME} is not restarted: ${command} (pid 42) holds ${runtime}/bercail-desk-restore.lock; try again when it ends`,
        ),
      );
    }
    expect(alive()).toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("a lock open error or broken flock is not a busy desk", () =>
  Effect.gen(function* () {
    mkdirSync(restoreLock());
    expect((yield* restart("t9")).stderr[0]).toContain(`could not open ${restoreLock()}`);
    rmSync(restoreLock(), { recursive: true });
    writeFileSync(join(bin(), "flock"), "#!/bin/sh\nexit 64\n", { mode: 0o755 });
    expect((yield* restart("t9")).stderr[0]).toContain("exited 64");
    expect(alive()).toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

linuxOnly("with no flock to hold the restore's lock the restart refuses, and nothing is ended or typed", () =>
  Effect.gen(function* () {
    // The tools the stand-ins run, and no flock.
    const tools = join(dir, "tools");
    mkdirSync(tools);
    for (const tool of ["bash", "cat", "grep", "jq", "mv", "rm", "sleep", "tee"]) {
      const found = spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
      symlinkSync(found, join(tools, tool));
    }
    vi.stubEnv("PATH", `${bin()}:${tools}`);
    expect(yield* restart("t9")).toEqual(
      failed(
        `${NAME} is not restarted: bercail desk restart needs flock, so a restart and a restore never type into one desk at once (util-linux on Linux, brew install flock on macOS)`,
      ),
    );
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

// The compiled restore, in this process, and the lines it printed.
const restore = () =>
  Effect.gen(function* () {
    const out = (yield* TestConsole.logLines).length;
    const err = (yield* TestConsole.errorLines).length;
    const exit = yield* Effect.exit(runCli(["desk", "restore"]));
    return {
      ok: Exit.isSuccess(exit),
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

// Until TEST holds, for a process this one cannot wait on.
const until = (what: string, test: () => boolean) =>
  Effect.promise(async () => {
    for (let i = 0; i < 200 && !test(); i++) {
      await new Promise((done) => setTimeout(done, 25));
    }
    expect(test(), what).toBe(true);
  });

linuxOnly("a restart and a restore never type at once: each refuses while the other holds the lock", () =>
  Effect.gen(function* () {
    // The restart, held at its second look, after it took the lock.
    vi.stubEnv("HC_HANG", "1");
    const restarting = yield* Effect.forkChild(restart("t9"));
    const log = join(dir, "hc.log");
    yield* until("the second look", () => existsSync(log) && readFileSync(log, "utf8").split("get t9").length > 2);
    expect(yield* restore()).toEqual({ ok: false, stdout: [], stderr: ["warning: another desk restore is running"] });
    yield* Fiber.interrupt(restarting);
    vi.stubEnv("HC_HANG", "");
    // The restore, held at its hc ls, after it took the lock.
    const listing = join(dir, "listing");
    writeFileSync(join(dir, "hc-ls-hangs"), `#!/bin/sh\n: >"${listing}"\nexec sleep 30\n`, { mode: 0o755 });
    vi.stubEnv("HC_BIN", join(dir, "hc-ls-hangs"));
    // Restart's test clock would time out the restore's hc before flock's real wait ends.
    const restoring = yield* Effect.forkChild(TestClock.withLive(restore()));
    yield* until("the restore's hc ls", () => existsSync(listing));
    vi.stubEnv("HC_BIN", join(bin(), "hc"));
    writeFileSync(join(bin(), "lslocks"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(yield* restart("t9")).toEqual(
      failed(`${NAME} is not restarted: could not take ${restoreLock()} within 6s; holder unknown; try again`),
    );
    yield* Fiber.interrupt(restoring);
    expect(alive(), "the desk's Pi was ended").toBe(true);
    expect(sent()).toBeUndefined();
  }),
);

// bash's arithmetic read 08 as octal and stopped; a number past 999999 is no
// wait anyone means, and 310 nines is no finite one.
linuxOnly("a wait that is no whole number of seconds, or other words, are refused before hc is asked", () =>
  Effect.gen(function* () {
    const nines = "9".repeat(310);
    for (const [name, given] of [
      ["BERCAIL_DESK_RESTART_WAIT", "1.5"],
      ["BERCAIL_DESK_RESTART_WAIT", "08"],
      ["BERCAIL_DESK_RESTART_WAIT", nines],
      ["BERCAIL_DESK_RESTART_HC_WAIT", "Infinity"],
      ["BERCAIL_DESK_RESTART_HC_WAIT", "08"],
      ["BERCAIL_DESK_RESTART_HC_WAIT", "1000000"],
      ["BERCAIL_DESK_RESTART_HC_WAIT", nines],
    ]) {
      vi.stubEnv("BERCAIL_DESK_RESTART_WAIT", "2");
      vi.stubEnv("BERCAIL_DESK_RESTART_HC_WAIT", "1");
      vi.stubEnv(name, given);
      expect(yield* restart("t9"), `${name}=${given}`).toEqual(
        failed(`${name} is whole seconds from 0 to 999999, not ${given}`),
      );
    }
    const usage = (why: string) => ({
      ok: false,
      stdout: [],
      stderr: [`bercail desk restart: ${why}; run bercail desk restart --help`],
    });
    expect(yield* restart()).toEqual(usage("missing <desk>"));
    expect(yield* restart("t9", "t8")).toEqual(usage('unexpected argument "t8"'));
    expect(existsSync(join(dir, "hc.log")), "hc was asked").toBe(false);
    expect(alive()).toBe(true);
  }),
);

// Parity: resumeCommand, piPick and atShell (src/desk/resume.ts) give what
// bash's desk_resume_command, _desk_pi_pick and DESK_AT_SHELL_JQ gave, kept from
// the last bash that had them.
const layers = () =>
  platformLayer({ os: "linux", target: "linux-x64" }).pipe(
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
    ),
  );

// An effect of the port's, with what it printed on stderr.
const port = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const err = (yield* TestConsole.errorLines).length;
    const exit = yield* Effect.exit(effect);
    return {
      ok: Exit.isSuccess(exit),
      value: Exit.isSuccess(exit) ? exit.value : undefined,
      stderr: (yield* TestConsole.errorLines).slice(err),
    };
  }).pipe(Effect.provide(layers())) as Effect.Effect<{ ok: boolean; value: A | undefined; stderr: Array<unknown> }>;

// What lib/desk.sh's desk_resume_command gave for each record below at 187dab55,
// the last bash that had it: its line, or its error, @DIR@ for the test's folder.
const BASH_LINES = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/desk-resume-line.json"), "utf8")) as Record<
  string,
  unknown
>;

linuxOnly("the resume line is bash's desk_resume_command's, quoting, flags and refusals alike", () =>
  Effect.gen(function* () {
    const lead = join(dir, "home/.local/share/bercail/pi/lead.json");
    writeFileSync(lead, JSON.stringify(["pi", "--model", "fake/opus:high", "-e", "npm:pi-claude-bridge@0.13.2"]));
    const odd = join(dir, "a b'c$\"d\n~#é");
    mkdirSync(odd);
    const base = { address: "t9", session: "s1", cwd: work, harness: "pi", session_file: `${work}/s1.jsonl` };
    const records: Array<[string, Record<string, unknown>]> = [
      ["unguarded, its --model kept over the lead's", { ...base, args: ["--model", "fake/fable"] }],
      ["unguarded, the lead's --model taken", { ...base, args: ["--thinking", "high"] }],
      ["unguarded, --model=", { ...base, args: ["--model=fake/fable"] }],
      ["no args", { ...base, args: null }],
      ["guarded, as recorded", { ...base, args: ["-e", "/x/guard.ts", "--model", "m"] }],
      [
        "a reviewer, its bridge pin swapped",
        { ...base, args: ["--extension", "npm:pi-claude-bridge@0.1.0", "-e", "/r/review.ts"] },
      ],
      ["the bridge swapped after the lead's merge", { ...base, args: ["-e", "npm:pi-claude-bridge@0.1.0"] }],
      ["an API key", { ...base, args: ["--api-key=sk-test"] }],
      ["an API key, guarded", { ...base, args: ["-e", "/x/guard.ts", "--api-key", "sk-test"] }],
      ["a transcript never written", { ...base, session_file: `${work}/none.jsonl` }],
      ["a relative transcript", { ...base, session_file: "s1.jsonl" }],
      ["no transcript", { ...base, session_file: null }],
      ["another session's transcript", { ...base, session: "s2" }],
      ["a session that is a number", { ...base, session: 12, session_file: null }],
      [
        "words %q quotes",
        {
          ...base,
          cwd: odd,
          args: [
            "",
            "tab\there",
            "new\nline",
            "ünï €",
            "~x",
            "#h",
            "a=~b",
            "x:~",
            "bell\u0007",
            "del\u007f",
            "{}[]*?!",
          ],
        },
      ],
    ];
    const installed = wrapper;
    rmSync(installed);
    const compared: Array<string> = [];
    for (const agent of [false, true]) {
      if (agent) {
        mkdirSync(dirname(installed), { recursive: true });
        writeFileSync(installed, "", { mode: 0o755 });
      }
      for (const pi of [`${pathbin()}/pi`, `${dir}/a pi`]) {
        for (const [what, r] of records) {
          const name = `${what}, ${pi === `${dir}/a pi` ? "a pi" : "pi"}, agent ${agent}`;
          const want = JSON.parse(JSON.stringify(BASH_LINES[name]).replaceAll("@DIR@", dir));
          // Restart dies with the why of a line its record cannot give, as bash did.
          const got = yield* port(resumeCommand(r, pi).pipe(Effect.catchTag("Unbuildable", (u) => die(u.why))));
          expect({ ok: got.ok, stdout: got.value ?? "", stderr: got.stderr }, name).toEqual(want);
          compared.push(name);
        }
      }
    }
    expect(compared).toEqual(Object.keys(BASH_LINES));
    // Not bash's, on purpose: bash read the words back NUL by NUL, so a word
    // that held a NUL was typed as two (nul\0split as `nul split`) after its
    // checks had read it as one. The port types no line any word of which
    // holds one. The %q row above lost that word: bash quoted each word alone,
    // so its line is bash's with `nul split` taken out.
    const nul = ["error: a word of its resume line holds a NUL, which no argument can carry; start it by hand"];
    const split: Array<[Record<string, unknown>, string]> = [
      [{ ...base, args: ["--name", "nul\0split"] }, "pi"],
      [{ ...base, session_file: `${work}/s1\0.jsonl` }, "pi"],
      [{ ...base, cwd: `${work}\0` }, "pi"],
      [{ ...base, session: "s1\0" }, "pi"],
      [{ ...base, pi: "p\0i" }, "pi"],
      [base, "p\0i"],
    ];
    for (const [r, pi] of split) {
      const got = yield* port(resumeCommand(r, pi).pipe(Effect.catchTag("Unbuildable", (u) => die(u.why))));
      expect(got, JSON.stringify([r, pi])).toEqual({ ok: false, value: undefined, stderr: nul });
    }
    writeFileSync(lead, JSON.stringify(["pi", "--name", "lead\0word"]));
    expect(yield* port(resumeCommand(base, "pi").pipe(Effect.catchTag("Unbuildable", (u) => die(u.why))))).toEqual({
      ok: false,
      value: undefined,
      stderr: nul,
    });
    // Pi's own words for the lead that is gone; a jq that stops on a word that
    // is not text fails, where bash printed jq's message.
    rmSync(lead);
    const gone = { ...base, args: ["--thinking", "high"] };
    expect(yield* port(resumeCommand(gone, "pi"))).toEqual({
      ok: false,
      value: undefined,
      stderr: [`error: ${lead} is missing; run bercail update`],
    });
    writeFileSync(lead, JSON.stringify(["pi", "--model", "fake/opus:high"]));
    const number = { ...base, args: [5, "--thinking"] };
    expect(yield* port(resumeCommand(number, "pi"))).toEqual({
      ok: false,
      value: undefined,
      stderr: [`error: ${lead} or a desk record's flags cannot be read`],
    });
  }),
);

linuxOnly("a failed read of --version output is not a failed start", () =>
  Effect.gen(function* () {
    const want = join(pathbin(), "pi");
    const own = join(bin(), "pi");
    fakePi(want, "99.0.0");
    fakePi(own, "99.0.0");
    for (const stream of ["stdout", "stderr"]) {
      const pick = piPick(work, want).pipe(
        Effect.updateService(Proc, (proc) => ({
          ...proc,
          run: (command, args) => {
            const method = args.includes(want) ? `fromReadable(${stream})` : "spawn";
            const cause = PlatformError.systemError({ _tag: "Unknown", module: "ChildProcess", method });
            return Effect.fail(new ProcError({ command, cause }));
          },
        })),
      );
      const read = "ran, but its --version output could not be read";
      const start = "could not start for --version";
      expect((yield* port(pick)).value, stream).toEqual({
        ok: false,
        pi: want,
        note: `its pi ${want} ${read}, and bercail's pi ${own} ${start}; put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`,
        extraBytes: read.length + start.length - 2 * "fails on --version".length,
      });
    }
  }),
);

linuxOnly("a pi that cannot start, times out or is interrupted on --version says which", () =>
  Effect.gen(function* () {
    const pi = join(bin(), "pi");
    fakePi(pi, "99.0.0");
    const refused = (why: string) => ({
      ok: false,
      pi,
      note: `its pi ${pi} ${why}, and it is the first pi on bercail's PATH too; put Pi ${MIN} or newer first on PATH (bercail bstack setup installs it)`,
      extraBytes: why.length - "fails on --version".length,
    });
    const slow = piPick(work, pi).pipe(
      Effect.updateService(Proc, (proc) => ({
        ...proc,
        run: (command, _, options) => Effect.fail(new ProcTimeout({ command, timeout: options?.timeout ?? 0 })),
      })),
    );
    expect((yield* port(slow)).value).toEqual(refused("did not answer in 10 seconds when asked for --version"));
    expect((yield* port(piPick(join(dir, "gone"), pi))).value).toEqual(refused("could not start for --version"));
    writeFileSync(pi, "#!/bin/sh\nkill -TERM $$\n");
    expect((yield* port(piPick(work, pi))).value).toEqual(refused("was interrupted during --version"));
  }),
);

// What lib/desk.sh's _desk_pi_pick gave on each case below at 47c60888, the last
// bash that had it: ok or no, DESK_PI and DESK_PI_NOTE, @MIN@ for the oldest Pi bercail runs.
const BASH_PICKS = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/desk-pi-pick.json"), "utf8")) as Record<
  string,
  string
>;

linuxOnly("the pi a desk starts on, and why, is bash's _desk_pi_pick's", () =>
  Effect.gen(function* () {
    vi.stubEnv("PATH", bin());
    const good = join(dir, "good/pi");
    const old = join(dir, "old/pi");
    const fails = join(dir, "fails/pi");
    const quiet = join(dir, "quiet/pi");
    for (const path of [good, old, fails, quiet]) {
      mkdirSync(dirname(path));
    }
    fakePi(good, "v99.0.0");
    fakePi(old, "0.75.5", true);
    writeFileSync(fails, "#!/bin/sh\necho 99.0.0\nexit 1\n", { mode: 0o755 });
    writeFileSync(quiet, "#!/bin/sh\necho pi dev build\n", { mode: 0o755 });
    // An old version on stderr, then a new one on stdout: 2>&1 reads the old first.
    const mixed = join(dir, "mixed/pi");
    mkdirSync(dirname(mixed));
    writeFileSync(mixed, "#!/bin/sh\necho 0.1.0 >&2\necho 99.0.0\n", { mode: 0o755 });
    writeFileSync(join(dir, "shim"), "#!/bin/sh\nif [ -e .old-pi ]; then echo 0.75.5; else echo 99.0.0; fi\n", {
      mode: 0o755,
    });
    writeFileSync(join(work, ".old-pi"), "");
    writeFileSync(join(dir, "plain"), "#!/bin/sh\necho 99.0.0\n");
    const own = join(bin(), "pi");
    const cases: Array<[string, string | undefined, Array<string>]> = [
      ["no own pi", undefined, ["", good, old, fails, quiet, mixed, `${dir}/gone`, `${dir}/plain`, dir, `${dir}/shim`]],
      ["a good own pi", good, ["", old, fails, mixed, `${dir}/shim`, own]],
      ["an old own pi", old, ["", fails, quiet, own]],
      ["a mixed own pi", mixed, ["", good, own]],
      ["an own pi that is the desk's", fails, [own]],
    ];
    const compared: Array<string> = [];
    for (const [what, first, wants] of cases) {
      rmSync(own, { force: true });
      if (first !== undefined) {
        copyFileSync(first, own);
        accessSync(own, constants.X_OK);
      }
      for (const want of wants) {
        const name = `${what}, want ${want.replace(dir, "@DIR@")}`;
        // The failing stand-in exits 1. Bash did not include that status in its note.
        const bash = String(BASH_PICKS[name]);
        const detailed = bash.replace("fails on --version", "exited with code 1 on --version");
        const [ok, pi, note] = detailed.replaceAll("@DIR@", dir).replaceAll("@MIN@", MIN).split("|");
        const extraBytes = detailed.length - bash.length;
        expect((yield* port(piPick(work, want))).value, name).toEqual({ ok: ok === "ok", pi, note, extraBytes });
        compared.push(name);
      }
    }
    expect(compared).toEqual(Object.keys(BASH_PICKS));
    rmSync(own);
    expect((yield* port(piPick(work, "", "no pi there"))).value?.note).toMatch(
      /^no pi there, and bercail's PATH finds no pi; /,
    );
  }),
);

// What jq said of each terminal with lib/desk.sh's DESK_AT_SHELL_JQ at_shell,
// at 187dab55, the last bash that had it.
linuxOnly("a terminal is at its own shell when bash's DESK_AT_SHELL_JQ said it is", () =>
  Effect.sync(() => {
    const at = (name: unknown, argv: unknown, fields: Record<string, unknown> = {}) => ({
      pid: 7,
      foreground: { name, pid: 7, argv },
      ...fields,
    });
    const terminals: Array<[Record<string, unknown>, boolean]> = [
      [at("bash", ["/usr/bin/bash"]), true],
      [at("bash", ["-bash"]), true],
      [at("zsh", ["-zsh", "-l"]), true],
      [at("bash", ["bash", "-i", "--login"]), true],
      [at("bash", ["bash", "-li", "-il"]), true],
      [at("bash", ["/usr/bin/zsh"]), true],
      [at("fish", ["/bin/fish"]), true],
      [at("bash", ["bash", "-c", "x"]), false],
      [at("bash", ["bash", "-c"]), false],
      [at("sh", ["sh", "-i", "-c"]), false],
      [at("bash", ["/usr/bin/bash", "-ic", "exec x"]), false],
      [at("bash", ["bash", "/s/script.sh"]), false],
      [at("bash", ["bash", 5]), false],
      [at("bash", []), false],
      [at("bash", "bash"), false],
      [at("bash", null), false],
      [at("bash", [5]), false],
      [at("bash", ["a/b/"]), false],
      [at("bash", [""]), false],
      [at("pi", ["bash"]), false],
      [at(null, ["bash"]), false],
      [at("bash", ["bash"], { pid: 8 }), false],
      [at("bash", ["bash"], { pid: "7" }), false],
      [{ pid: null, foreground: { name: "bash", argv: ["bash"] } }, true],
      [{ pid: 7, foreground: null }, false],
      [{ pid: 7, foreground: "bash" }, false],
      [{ pid: 7 }, false],
    ];
    for (const [terminal, jqSays] of terminals) {
      // No pid on either side is null == null to jq; the port names no process
      // without one, and given_shell never takes a null pid anyway.
      const pidless = terminal.pid === null;
      expect(atShell(terminal), JSON.stringify(terminal)).toBe(jqSays && !pidless);
    }
    // A shell report with a field past a double's range is no report: given_shell
    // never reads its reason as missing.
    expect(jqRead('{"pid":42,"reason":1e400,"foreground":{"name":"bash","pid":42,"argv":["bash"]}}')).toBeUndefined();
    // The foreground's pid as written, through the reader restart uses: one a double
    // would round to the shell's is another process, as jq's == said. 42.0 is the
    // same number to jq, but no pid as written; the port names no process by it.
    for (const [text, port] of [
      ['{"pid":42,"foreground":{"name":"bash","pid":42,"argv":["bash"]}}', true],
      ['{"pid":42,"foreground":{"name":"bash","pid":42.000000000000000000001,"argv":["bash"]}}', false],
      ['{"pid":42,"foreground":{"name":"bash","pid":42.0,"argv":["bash"]}}', false],
    ] as const) {
      expect(atShell(jqRead(text)?.value), text).toBe(port);
    }
  }),
);

// The refusal reads its files as jq did: what jq stops on is never a value or
// nothing, a value is the one jq prints, and two texts with the same tokens are
// one jq -c line. jqRead is stricter where jq reads more (two values, nan).
linuxOnly("a file jq would not read as one JSON text is never a value, nor nothing", () =>
  Effect.sync(() => {
    const deep = (n: number) => `${"[".repeat(n)}${"]".repeat(n)}`;
    const texts = [
      "",
      " \t\r\n",
      "\v",
      "\f{}",
      "{}\v",
      '{"a":1}',
      ' {"a" : [1, 2.50, -0, 1e2, 1E400]}\r\n',
      "9007199254740993",
      "100000000000000000000000000001",
      '"\\ud800"',
      '"\\ud800\\u0041"',
      '"\\ud800\\udc00"',
      '"\\udc00"',
      '"\\\\ud800"',
      '{"\\ud800":1}',
      '"a\tb"',
      "{}{}",
      '{"a":1}\n{"a":1}',
      '1 {"a":1}',
      '{"a":1',
      "nan",
      "Infinity",
      ".5",
      "01",
      "﻿{}",
      deep(10_000),
      deep(10_001),
    ];
    for (const text of texts) {
      const jq = spawnSync("jq", ["-c", "."], { input: text, encoding: "utf8" });
      const lines = jq.stdout === "" ? [] : jq.stdout.replace(/\n$/, "").split("\n");
      const read = jqRead(text);
      const what = JSON.stringify(text).slice(0, 40);
      if (jq.status !== 0) {
        expect(read, what).toBeUndefined();
      } else if (lines.length === 0) {
        expect(read, what).toBeNull();
      } else if (read !== undefined && read !== null) {
        expect(lines, what).toHaveLength(1);
        // jq reads a lone low half as U+FFFD; JSON.parse keeps it.
        const value = JSON.stringify(read.value).replaceAll(/\\ud[c-f][0-9a-f]{2}/g, "\ufffd");
        expect(value, what).toEqual(JSON.stringify(JSON.parse(lines[0] ?? "")));
      }
    }
    // Same tokens, same jq -c line; a change past a double's precision is a change.
    const line = (text: string) => spawnSync("jq", ["-c", "."], { input: text, encoding: "utf8" }).stdout;
    for (const [a, b] of [
      ['{"a": [1, 2]}', '{"a":[1,2]}\n'],
      ['{"n":9007199254740992}', '{"n":9007199254740993}'],
      ['{"n":1.0}', '{"n":1}'],
      ['{"s":"a b"}', '{"s":"ab"}'],
    ] as const) {
      expect(jqRead(a)?.tokens === jqRead(b)?.tokens, `${a} ${b}`).toBe(line(a) === line(b));
    }
    // The top object's pid as written, which, when digits, is what jq -r .pid prints.
    for (const [text, written] of [
      ['{"pid": 42 }', "42"],
      ['{"pid":42.0}', "42.0"],
      ['{"pid":4.2e1}', "4.2e1"],
      ['{"pid":"42"}', '"42"'],
      ['{"pid":-0}', "-0"],
      ['{"pid":null}', "null"],
      ['{"pid":1,"a":{"pid":7},"pid":42}', "42"],
      ['{"pid":100000000000000000001}', "100000000000000000001"],
      ['{"a":{"pid":7}}', undefined],
      ['{"pid":{"pid":7}}', undefined],
      ['[{"pid":7}]', undefined],
    ] as const) {
      expect(jqRead(text)?.pid, text).toBe(written);
      if (written !== undefined && /^[0-9]+$/.test(written)) {
        expect(spawnSync("jq", ["-r", ".pid"], { input: text, encoding: "utf8" }).stdout, text).toBe(`${written}\n`);
      }
    }
  }),
);
