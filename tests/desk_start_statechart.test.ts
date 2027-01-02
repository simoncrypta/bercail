import { hash } from "node:crypto";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
// @ts-expect-error Herdr loads this mod as plain JavaScript.
import Desk from "../bercail/mods/bercail-desk/main.js";
import { setHerdr } from "./herdr-stub.ts";
import { isolate, json, ROOT } from "./shell.ts";

const model = join(ROOT, "tests/statechart/desk-start");
const graph = json(join(model, "graph.json"));
it.each(["spec", "config"])("replays the current desk start %s", (key) => {
  expect(hash("sha256", readFileSync(join(model, graph[key])))).toBe(graph[`${key}_sha256`]);
});

function space() {
  const { dir, home, env, stub, run } = isolate();
  const helper = join(home, ".config/worktrunk/herdr-layout.sh");
  mkdirSync(join(home, ".config/worktrunk"), { recursive: true });
  symlinkSync(join(ROOT, "config/worktrunk/herdr-layout.sh"), helper);
  const cwd = join(dir, "tmp"); // Shell has moved since the space opened.
  const [state, calls] = [join(dir, "desks"), join(dir, "calls")];
  writeFileSync(state, "[]");
  Object.assign(env, { HC_STATE: state, HC_LOG: calls, CALL_LOG: calls, FAKE_STATE: dir, CORE_PATH: env.PATH });
  Object.assign(env, { WT_HERDR_AGENT_PROMPT: "job", WT_HERDR_ISSUE: "demo" });
  stub("herdr-app", 'exec bash "$ROOT/tests/fixtures/layout-herdr-app" "$@"');
  const core = `PATH="$CORE_PATH" # hc-core uses flock internally even when the window has none.
    echo "probe $1" >> "$HC_LOG"
    if flock -n "$LOCK" true; then echo "unlocked $1" >> "$HC_LOG"; fi
    if [ "$1" = "$DIE" ]; then kill -KILL $$; fi
    if [ "$1:$FAULT" = ls:Unknown ]; then echo "$BAD" "$EXTRA"; exit; fi
    if [ "$1:$FAULT" = run:Failed ]; then exit 1; fi
    exec bash "$ROOT/tests/fixtures/hc-core" "$@"`;
  stub("hc", core);
  const key = run(["bash", "-c", "pwd -P | cksum | cut -d' ' -f1"]).output.trim();
  env.LOCK = join(home, ".local/state/bercail", `bercail-space-${key}.lock`);
  const handoff = () => run(["bash", "-c", 'source "$1" && wt_herdr_handoff_agent Demo "$PWD"', "job", helper]);
  const shown = { id: "sp-child", folder: dir, tabs: [{ id: "tb", named: true }] };
  const app = setHerdr({
    home,
    terminals: [{ address: "t9", state: "live", labels: {} }],
    panes: [{ tab: "tb", terminal: "t9", cwd }],
    files: { [helper]: readFileSync(helper, "utf8") },
    exec(cmd, args) {
      if (cmd === "git" || args[0] === "exec") return { code: 0, stdout: "", stderr: "" };
      const { status, output } = run([cmd, ...args], { env: { XDG_RUNTIME_DIR: cwd, EXTRA: '{"terminals":[]}' } });
      return { code: status ?? 1, stdout: output, stderr: "" };
    },
  });
  const desk = Object.assign(new Desk(), { git: {}, starting: {}, hadDesk: new Set() });
  return { handoff, desk, shown, app, env, cwd, state, calls, run };
}

it("showing a space while handoff starts its desk leaves only the job desk", async () => {
  const { handoff, desk, shown, state, app } = space();
  const opening = desk.start(shown, true); // Saw no desk. Finish handoff during the first await.
  const job = handoff();
  await opening;
  expect(job.status, job.output).toBe(0);
  expect(app.notes).toEqual([]);
  expect(json(state).map((t: any) => t.labels["bercail.issue"])).toEqual(["demo"]);
});

it("without flock the window starts a desk once and keeps it", async () => {
  const { desk, shown, env, run, app, state } = space();
  expect(run(["bash", "-c", '. "$ROOT/tests/tool_path.sh" && tool_path bin bash jq cksum cut']).status).toBe(0);
  env.PATH = join(shown.folder, "bin");
  for (let attempt = 0; attempt < 2; attempt++) {
    await desk.start(shown, true);
    expect(json(state)).toMatchObject([{ address: "t100", state: "live" }]);
  }
  expect(app.notes).toEqual([]);
});

for (const [from, action, to] of graph.steps) {
  if (action === "Take" || action === "Check") continue; // The hc probes observe these on each return edge.
  const before = graph.states[from].vars;
  const mod = before.mod !== "idle";
  const starting = (mod ? before.mod : before.handoff) === "starting";
  it(`desk start ${from}: ${action} -> ${to}`, async () => {
    const { handoff, desk, shown, app, env, cwd, state, calls, run } = space();
    if (before.desks && mod) expect(handoff().status).toBe(0);
    if (before.desks && !mod) await desk.start(shown, true);
    const live = json(state);
    expect(live).toHaveLength(before.desks);
    writeFileSync(calls, "");
    env.BAD = before.desks ? '{"terminals":[{"address":"t100","state":"l1ve"}]}' : '{"terminals":[{}]}';
    env.FAULT = action;
    env.DIE = action === "Died" ? (starting ? "run" : "ls") : "";
    if (mod) await desk.start(shown, true);
    const message = mod ? app.notes[0]?.body : handoff().output;
    expect(json(state)).toHaveLength(graph.states[to].vars.desks);
    if (action === "Unknown") expect(message).toContain("UNKNOWN");
    if (before.desks) expect(json(state)).toEqual(live);
    if (action === "Started" && mod) expect(json(state)[0]).toMatchObject({ cwd, parent: "t9" });
    const probes = readFileSync(calls, "utf8").match(/(?:probe|unlocked) \w+/g);
    expect(probes).toEqual(starting ? ["probe ls", "probe run"] : ["probe ls"]);
    expect(run(["flock", "-n", env.LOCK!, "true"]).status).toBe(0);
  });
}
