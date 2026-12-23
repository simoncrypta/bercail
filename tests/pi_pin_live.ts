// Real Pi, no network: every bercail role refuses a launch whose --model pin
// was replaced during session_start, including a replacement by a free model.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, fails, killAll, pass, sleep, Term, waitFor } from "./live_term.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const pi = process.env.PI_FALLBACK_BIN || "pi";
const dir = mkdtempSync(join(tmpdir(), "pi-pin-"));
const agent = join(dir, "agent");
const requests = join(dir, "requests");
mkdirSync(agent, { recursive: true });
mkdirSync(join(dir, "run"), { mode: 0o700 });
writeFileSync(join(agent, "settings.json"), JSON.stringify({ extensions: [join(root, "tests/pi_pin_console.ts")] }));
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_|XDG_)/.test(key)),
);
const env = {
  ...clean,
  HOME: dir,
  XDG_CONFIG_HOME: join(dir, "config"),
  XDG_DATA_HOME: join(dir, "data"),
  XDG_STATE_HOME: join(dir, "state"),
  XDG_CACHE_HOME: join(dir, "cache"),
  XDG_RUNTIME_DIR: join(dir, "run"),
  TMPDIR: dir,
  PI_CODING_AGENT_DIR: agent,
  PI_OFFLINE: "1",
  SHEP_PI_REQUESTS: requests,
};
const args = [
  "--offline",
  "--no-session",
  "--no-context-files",
  "-e",
  join(root, "tests/shep_pi_provider.ts"),
  "-e",
  join(root, "bstack/pi/extensions/fallback.ts"),
];
function launch(role: string, model = "fake/model", extraEnv = {}) {
  try {
    rmSync(requests);
  } catch {}
  const result = spawnSync(pi, [...args, "--model", model, "-p", "test"], {
    cwd: dir,
    env: { ...env, BERCAIL_ROLE: role, ...extraEnv },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { ...result, output: `${result.stdout}\n${result.stderr}`, requested: existsSync(requests) };
}

try {
  for (const role of ["lead", "builder", "judge", "autopilot", "shep", "discuss", "shep-bg"]) {
    const run = launch(role);
    if (run.status === 0 || run.requested || !run.output.includes("--model fake/model selected console/other instead"))
      fail(`${role}: status=${run.status} requested=${run.requested} output=${run.output}`);
    else pass(`${role} refuses the model a provider-replacing extension selected`);
  }
  for (const role of ["lead", "shep", "shep-bg"]) {
    const run = launch(role, "console/other-free", { PI_PIN_FREE: "1" });
    if (run.status === 0 || run.requested || !run.output.includes("console/other-free is a free model"))
      fail(`${role} free: status=${run.status} requested=${run.requested} output=${run.output}`);
    else pass(`${role} refuses a free model before its prompt`);
  }
  const unknown = launch("lead", "fake/not-listed", { PI_PIN_PASS: "1" });
  if (unknown.status === 0 || unknown.requested || !unknown.output.includes("Pi has no model fake/not-listed"))
    fail(`unknown id: status=${unknown.status} requested=${unknown.requested} output=${unknown.output}`);
  else pass("Pi's custom-id fallback does not bypass an unknown pin");

  const valid = launch("lead", "fake/model", { PI_PIN_PASS: "1" });
  if (valid.status !== 0 || !valid.requested || !valid.output.includes("Shep report:"))
    fail(
      `a listed private model still runs: status=${valid.status} requested=${valid.requested} output=${valid.output}`,
    );
  else pass("a listed private model still runs");

  if (process.platform === "linux") {
    const term = await Term.start([pi, ...args, "--model", "fake/model"], {
      env: { ...env, BERCAIL_ROLE: "lead" },
      cwd: dir,
      log: join(dir, "tui.log"),
    });
    try {
      const deadline = Date.now() + 15_000;
      while (!term.exited() && Date.now() < deadline) await sleep(100);
      const screen = term.screenSince(0);
      if (!term.exited() || !screen.includes("--model fake/model selected console/other instead"))
        fail(`TUI refusal: exited=${term.exited()} screen=${screen}`);
      else pass("an interactive desk exits on the refusal instead of idling on the substitute");
    } finally {
      await term.stop();
    }

    const events = join(dir, "events");
    const logged = (line: string) => existsSync(events) && readFileSync(events, "utf8").includes(line);
    // Pi keeps text entered during startup in the editor and does not run it, so
    // press Enter again until it takes. On an empty editor Enter does nothing.
    const enter = async (term: Term, text: string, done: () => boolean) => {
      await term.type(text);
      return waitFor(
        text,
        async () => {
          if (done()) return true;
          await term.send("\r", 500);
          return done();
        },
        { term },
      );
    };
    const desk = (log: string, extraEnv = {}) => {
      rmSync(events, { force: true });
      rmSync(requests, { force: true });
      return Term.start([pi, ...args, "--model", "fake/model"], {
        env: { ...env, BERCAIL_ROLE: "lead", PI_PIN_PASS: "1", PI_PIN_EVENTS: events, ...extraEnv },
        cwd: dir,
        log: join(dir, log),
      });
    };

    const manual = await desk("manual-tui.log");
    try {
      if (
        (await enter(manual, "/switch-to-other", () => logged("command console/other"))) &&
        (await enter(manual, "/new", () => logged("session new fake/model"))) &&
        (await enter(manual, "hello", () => existsSync(requests)))
      )
        pass("/new after a manual /model switch goes back to the pin and still answers");
      else fail(`/new after a manual switch: ${manual.screenSince(0)}`);
    } finally {
      await manual.stop();
    }

    const toFree = await desk("free-tui.log", { PI_PIN_FREE: "1" });
    try {
      await enter(toFree, "/switch-to-other", () => logged("command console/other-free"));
      await toFree.type("hello");
      const deadline = Date.now() + 15_000;
      while (!toFree.exited() && Date.now() < deadline) await sleep(100);
      if (!toFree.exited() || existsSync(requests) || !toFree.screenSince(0).includes("other-free is a free model"))
        fail(`mid-session free: exited=${toFree.exited()} requested=${existsSync(requests)}`);
      else pass("a switch to a free model mid-session refuses the next prompt");
    } finally {
      await toFree.stop();
    }
  }
} finally {
  killAll();
  rmSync(dir, { recursive: true, force: true });
}
if (fails.length) process.exitCode = 1;
