import { once } from "node:events";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT, writeJson } from "./shell.ts";

function piCode(ctx: TestContext) {
  const shell = isolateCli(ctx);
  shell.needCompiled(ctx);
  const { home, env, run, stub } = shell;
  const share = join(home, ".local/share/bercail");
  const guard = join(share, "pi/extensions/guard.ts");
  const proc = env.BERCAIL_PROC_DIR!;
  const hc = join(shell.dir, "hc");
  env.HC_DATA = hc;
  mkdirSync(hc);
  stub(
    "hc",
    `printf '%s\\n' "$*" >>"$HC_DATA/calls"
[ "$1" = get ] && cat "$HC_DATA/$2.json" 2>/dev/null || exit 5`,
  );

  function code(rel: string, epoch: number, text = "") {
    const file = join(share, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${text}\n`);
    utimesSync(file, epoch, epoch);
  }

  function checked(argv: string[]) {
    const result = run(argv);
    expect(result.status, result.output).toBe(0);
    return result.output;
  }
  const ticks = Number(checked(["getconf", "CLK_TCK"]));
  // A fake /proc booted at 1000. Field 22 of stat is the start tick since boot.
  function processAt(pid: number, ppid: number, started: number, terminal: string, ...argv: string[]) {
    const dir = join(proc, String(pid));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(proc, "stat"), "cpu 0\nbtime 1000\n");
    writeFileSync(join(dir, "comm"), `${argv[0]}\n`);
    writeFileSync(join(dir, "cmdline"), `${argv.join("\0")}\0`);
    writeFileSync(join(dir, "environ"), `HOME=${home}\0HC_TERMINAL_ID=${terminal}\0`);
    writeFileSync(join(dir, "stat"), `${pid} (${argv[0]}) S ${ppid} ${"0 ".repeat(17)}${(started - 1000) * ticks}\n`);
  }
  function record(address: string, pid: number, extra = {}) {
    const dir = join(home, ".local/state/bercail/desk-sessions");
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, `${address}.json`), { address, harness: "pi", pid, ...extra });
  }
  function libs(command: string) {
    return checked([
      "bash",
      "-c",
      `set -euo pipefail
      source "$ROOT/lib/common.sh"
      for n in "\${BERCAIL_LIBS[@]}"; do source "$ROOT/lib/$n.sh"; done
      "$1"`,
      "libs",
      command,
    ]);
  }
  const bercail = (...args: string[]) => checked([join(ROOT, "bin/bercail"), ...args]);
  const report = () => bercail("shep", "stale-code", "--report");
  const deploy = () => libs("deploy_shep");
  const staleJson = () => bercail("shep", "stale-code");
  return { ...shell, share, guard, hc, code, processAt, record, report, deploy, staleJson };
}

it("update names each live Pi whose loaded code or its imports changed after it started, and how to restart it", (ctx) => {
  const { home, share, guard, hc, code, processAt, report } = piCode(ctx);
  code("pi-extensions/bercail-desk.ts", 1500);
  code("pi/extensions/guard.ts", 3000);
  code("pi/extensions/fallback.ts", 1500, 'import { x } from "./provider-error.ts";');
  code("pi/extensions/provider-error.ts", 3000);
  code("shep/pi/inbox.ts", 1500, 'import { y } from "./questions.ts";');
  code("shep/pi/questions.ts", 3000);
  code("shep/pi/background.ts", 1500);
  // Shep's Pi is a child of the terminal's bercail shep run.
  processAt(100, 1, 2000, "t1", "bash", "bercail", "shep", "run");
  processAt(
    101,
    100,
    2000,
    "t1",
    "pi",
    "-e",
    `${share}/pi-extensions/bercail-desk.ts`,
    "-e",
    `${share}/shep/pi/inbox.ts`,
  );
  processAt(200, 1, 2000, "t2", "bash", "bercail-desk-agent", "pi", "-e", guard);
  processAt(201, 200, 2000, "t2", "pi", "-e", guard);
  processAt(301, 1, 4000, "t3", "pi", "-e", guard);
  processAt(
    401,
    1,
    2000,
    "t4",
    "pi",
    "-e",
    `${share}/pi/extensions/fallback.ts`,
    "-e",
    `${share}/shep/pi/background.ts`,
  );
  // Started from the desk's shell, not the desk itself.
  processAt(501, 999, 2000, "t2", "pi", `--extension=${guard}`);
  processAt(601, 1, 2000, "t6", "pi", "-e", `${home}/elsewhere/guard.ts`);
  // An explore session on a main checkout: the person's own, on no list.
  processAt(801, 1, 2000, "t8", "pi", "-e", guard);
  const records = join(home, ".local/state/bercail/desk-sessions");
  mkdirSync(records, { recursive: true });
  writeJson(join(records, "t8.json"), { address: "t8", explore: true });
  processAt(701, 1, 2000, "t7", "grep", "-e", guard);
  writeJson(join(hc, "t1.json"), { pid: 100, labels: { "bercail.role": "shep" } });
  writeJson(join(hc, "t2.json"), {
    pid: 201,
    status: { state: "working" },
    labels: { "bercail.role": "agent", "bercail.issue": "app-1", "bercail.issue_title": "Fix it" },
  });
  writeJson(join(hc, "t4.json"), {
    pid: 401,
    name: "bg-app-2",
    cwd: "/w/app",
    labels: { "bercail.role": "agent", "bercail.shep": "bg", "bercail.issue": "app-2" },
  });
  expect(report()).toBe(`
Pi that may still run bercail code older than what is installed:
  - Shep (t1): quit the Shep terminal, then Start Shep; it continues its session · changed: questions.ts
  - desk t2 (app-1: Fix it) is working; bercail desk restart t2 restarts it once it is idle · changed: guard.ts
  - background Shep bg-app-2 (t4): let it report, then start a new one if app-2 still needs it: bercail shep bg --issue app-2 --cwd /w/app · changed: provider-error.ts
  - pid 501 (started from t2): quit it and start it again · changed: guard.ts
`);
});

it("update follows a chart .js import to its .ts source, prefers a real .js, and reports a missing .js", (ctx) => {
  const { share, code, processAt, report } = piCode(ctx);
  code("pi/extensions/pi-unicode-charts/src/index.ts", 1500, 'import { chart } from "./chart.js";');
  code("pi/extensions/pi-unicode-charts/src/chart.ts", 3000);
  processAt(101, 1, 2000, "", "pi", "-e", `${share}/pi/extensions/pi-unicode-charts/src/index.ts`);
  processAt(102, 1, 4000, "", "pi", "-e", `${share}/pi/extensions/pi-unicode-charts/src/index.ts`);
  code("pi/extensions/real/index.ts", 1500, 'import { x } from "./chart.js";');
  code("pi/extensions/real/chart.js", 1500);
  code("pi/extensions/real/chart.ts", 3000);
  processAt(103, 1, 2000, "", "pi", "-e", `${share}/pi/extensions/real/index.ts`);
  code("pi/extensions/gone/index.ts", 1500, 'import { x } from "./gone.js";');
  processAt(104, 1, 2000, "", "pi", "-e", `${share}/pi/extensions/gone/index.ts`);
  expect(report()).toBe(`
Pi that may still run bercail code older than what is installed:
  - pid 101: quit it and start it again · changed: chart.ts
  - pid 104: quit it and start it again · changed: gone.js
`);
});

it("update leaves an idle desk on older code running and names the restart, which is Shep's to run", async (ctx) => {
  const { guard, hc, code, processAt, report, start } = piCode(ctx);
  code("pi/extensions/guard.ts", 3000);
  const desk = start(["sleep", "300"]);
  const exit = once(desk, "exit");
  processAt(desk.pid!, 1, 2000, "t5", "pi", "-e", guard);
  writeJson(join(hc, "t5.json"), {
    address: "t5",
    state: "live",
    keep: true,
    pid: desk.pid,
    status: { state: "done" },
    labels: { "bercail.role": "agent", "bercail.issue": "app-5", "bercail.issue_title": "Ship it" },
  });
  const out = report();
  // It was our signal, not update's, that ended the desk.
  expect(desk.kill("SIGUSR1")).toBe(true);
  expect(await exit).toEqual([null, "SIGUSR1"]);
  expect(out).toMatch(
    /  - desk t5 \(app-5: Ship it\) is done; bercail desk restart t5 restarts it once it is idle · changed: guard\.ts\n$/,
  );
  expect(readFileSync(join(hc, "calls"), "utf8")).toBe("get t5 --json\n");
});

it("update says nothing when every live Pi started after its code last changed", (ctx) => {
  const { code, processAt, guard, report } = piCode(ctx);
  code("pi/extensions/guard.ts", 1500);
  processAt(201, 1, 2000, "t2", "pi", "-e", guard);
  expect(report()).toBe("");
});

it("a desk missing today's lead extensions is stale even when the files predate its start", (ctx) => {
  const { home, share, guard, hc, code, processAt, record, staleJson } = piCode(ctx);
  const actor = join(share, "pi/extensions/actor.ts");
  const siblings = join(share, "pi/extensions/siblings.ts");
  for (const name of ["guard", "actor", "siblings", "review"]) code(`pi/extensions/${name}.ts`, 1500);
  code("shep/pi/background.ts", 1500);
  const lead = ["pi", "-e", "npm:bridge", "--no-extensions", "-e", guard, "-e", actor, "-e", siblings];
  writeJson(join(share, "pi/lead.json"), [...lead, "-e", `${home}/other.ts`]);
  processAt(201, 1, 2000, "t2", "pi", "-e", guard, "-e", `${home}/actor.ts`, "--name", `--extension=${siblings}`);
  record("t2", 201, { start_ticks: "100000" });
  processAt(202, 201, 2000, "t2", "pi", "-e", guard); // Inherited the desk's terminal.
  const current = ["pi", "-e", guard, `--extension=${actor}`, "--extension", siblings];
  processAt(301, 1, 2000, "t3", ...current, "-e", `${home}/mine.ts`);
  record("t3", 301);
  processAt(401, 1, 2000, "t4", "pi", "-e", `${share}/pi/extensions/review.ts`);
  record("t4", 401);
  processAt(501, 1, 2000, "t5", "pi", "-e", guard, "-e", `${share}/shep/pi/background.ts`);
  record("t5", 501);
  processAt(601, 1, 2000, "t6", "pi", "-e", guard); // No desk record, as for a sibling.
  processAt(701, 1, 2000, "t7", "pi", "-e", guard);
  record("t7", 701, { start_ticks: "123" }); // Reused PID.
  processAt(801, 1, 2000, "t8", "pi", "-e", guard);
  record("t8", 801, { explore: true });
  expect(JSON.parse(staleJson())).toMatchObject([{ pid: 201, terminal: "t2", changed: [actor, siblings] }]);
  expect(readdirSync(hc)).toEqual([]);
});

it("a desk with every lead extension is stale if it lacks the installed wrapper extension", (ctx) => {
  const { share, guard, code, processAt, record, staleJson } = piCode(ctx);
  const wrapper = "pi-extensions/bercail-desk.ts";
  code(wrapper, 1500);
  code("pi/extensions/guard.ts", 1500);
  const lead = ["pi", "-e", guard];
  writeJson(join(share, "pi/lead.json"), lead);
  processAt(201, 1, 2000, "t2", ...lead);
  record("t2", 201);
  expect(JSON.parse(staleJson())).toMatchObject([{ pid: 201, changed: [join(share, wrapper)] }]);
});

it("update recommends restart for a desk extension named only after --", (ctx) => {
  const { share, guard, hc, code, processAt, record, staleJson, report } = piCode(ctx);
  const actor = join(share, "pi/extensions/actor.ts");
  const wrapper = "pi-extensions/bercail-desk.ts";
  code(wrapper, 1500);
  code("pi/extensions/guard.ts", 1500);
  code("pi/extensions/actor.ts", 1500);
  writeJson(join(share, "pi/lead.json"), ["pi", "-e", guard, "-e", actor]);
  processAt(201, 1, 2000, "t2", "pi", "-e", guard, "-e", join(share, wrapper), "--", "-e", actor);
  record("t2", 201, { args: ["-e", guard] });
  writeJson(join(hc, "t2.json"), { pid: 201, labels: { "bercail.role": "agent" } });
  const stale = JSON.parse(staleJson());
  const out = report();
  expect.soft(stale).toMatchObject([{ pid: 201, changed: [actor] }]);
  expect.soft(out).toContain("missing: actor.ts");
  expect.soft(out).not.toContain("restart each to load it");
  expect(out).toContain("bercail desk restart t2");
});

it("update names a role's Pi by its terminal, and an extension folder by its name", (ctx) => {
  const { share, hc, code, processAt, report } = piCode(ctx);
  code("pi/extensions/mdream/index.ts", 3000);
  processAt(201, 1, 2000, "t2", "pi", "-e", `${share}/pi/extensions/mdream/index.ts`);
  writeJson(join(hc, "t2.json"), { pid: 201, name: "app-1-judge", labels: { "bercail.role": "judge" } });
  expect(report()).toContain("\n  - judge app-1-judge (t2): let it finish, then start it again · changed: mdream\n");
});

it("with no /proc, as on macOS, no Pi is listed and update says nothing", (ctx) => {
  const { report, staleJson } = piCode(ctx);
  expect(staleJson()).toBe("[]\n");
  expect(report()).toBe("");
});

it("with no node on PATH, the report and an exec'd command say so in plain words, with the status a shell gives", (ctx) => {
  const { run } = piCode(ctx);
  const tools = run(["bash", "-c", `source "$ROOT/tests/tool_path.sh"; tool_path "$PWD/no-node" bash dirname`]);
  expect(tools.status, tools.output).toBe(0);
  const noNode = (call: string) =>
    run(["bash", "-c", `PATH="$PWD/no-node"; source "$ROOT/lib/common.sh"; ${call} || echo "went on: $?"`]);
  const said = (command: string) =>
    `error: bercail ${command} needs Node, and there is no node on PATH: install it, or a release that needs none: mise use -g packslip:github.com/simoncrypta/bercail\n`;
  expect(noNode("run_compiled shep stale-code --report")).toEqual({
    status: 0,
    output: `${said("shep")}went on: 127\n`,
  });
  expect(noNode("exec_compiled doctor")).toEqual({ status: 127, output: said("doctor") });
  // An install that runs a bundle: a deploy from a clone, or a curl install.
  const bundle = `mkdir -p tree/lib tree/libexec; cp "$ROOT/lib/common.sh" tree/lib/; : >tree/libexec/bercail.mjs
    PATH="$PWD/no-node"; source tree/lib/common.sh; run_compiled version`;
  expect(run(["bash", "-c", bundle])).toEqual({ status: 127, output: said("version") });
});

it("a loaded file changed in the second its Pi started, removed since, or behind an old symlink counts as changed", (ctx) => {
  const { code, home, share, guard, processAt, staleJson } = piCode(ctx);
  code("pi/extensions/guard.ts", 2000);
  code("pi/extensions/fallback.ts", 1500, 'import { x } from "./gone.ts";');
  code("pi/extensions/review.ts", 3000);
  const link = join(share, "pi/extensions/link.ts");
  symlinkSync("review.ts", link);
  lutimesSync(link, 1500, 1500);
  processAt(201, 1, 2000, "t2", "pi", "-e", guard, "-e", `${share}/pi/extensions/fallback.ts`);
  processAt(202, 1, 2000, "t3", "node", `${home}/bin/pi`, "-e", link);
  expect(JSON.parse(staleJson())).toMatchObject([
    { pid: 201, changed: [guard, join(share, "pi/extensions/gone.ts")] },
    { pid: 202, changed: [link] },
  ]);
});

it("with a Herdr core that does not answer, the update's list names each Pi by its pid and does not wait on hc", (ctx) => {
  const { dir, code, guard, processAt, stub, report } = piCode(ctx);
  code("pi/extensions/guard.ts", 3000);
  processAt(201, 1, 2000, "t2", "pi", "-e", guard);
  processAt(202, 1, 2000, "t3", "pi", "-e", guard);
  const calls = join(dir, "hc-calls");
  stub("hc", `echo "$*" >>'${calls}'; sleep 30`);
  const start = performance.now();
  const lines = report().split("\n");
  expect(performance.now() - start).toBeLessThan(10_000);
  expect(lines).toContain("  - pid 201 (started from t2): quit it and start it again · changed: guard.ts");
  expect(lines).toContain("  - pid 202 (started from t3): quit it and start it again · changed: guard.ts");
  // Once hc has timed out, the update asks it no more.
  expect(readFileSync(calls, "utf8")).toBe("get t2 --json\n");
});

const linux = it.skipIf(process.platform !== "linux");

function shepPackage(ctx: TestContext) {
  const shell = isolateCli(ctx);
  shell.needCompiled(ctx);
  const { home, run, stub, log } = shell;
  const dest = join(home, ".local/share/bercail/shep");
  const pi = join(dest, "pi");
  const calls = () => readFileSync(log, "utf8");
  stub(
    "node",
    `echo "$2 $3 $4" >>"$LOG"
     if [ "$OLD" = 1 ]; then echo install-shep-v0; exit 0; fi
     exec '${process.execPath.replaceAll("'", "'\\''")}' "$@"`,
  );
  function deploy(dry = false, old = false) {
    return run(
      [
        "bash",
        "-c",
        `for lib in common detect config shep; do source "$ROOT/lib/$lib.sh"; done
         INSTALL_SRC="$ROOT" DRY_RUN=$1 deploy_shep`,
        "deploy",
        dry ? "1" : "0",
      ],
      { env: { OLD: old ? "1" : "0" } },
    );
  }
  return { dest, pi, calls, deploy, stub, run, env: shell.env };
}

linux("Shep previews the same prune and copy order with a current or older CLI, without writing", (ctx) => {
  const { dest, pi, calls, deploy } = shepPackage(ctx);
  mkdirSync(join(pi, "old"), { recursive: true });
  const dropped = join(pi, "old/notes\n.txt");
  writeFileSync(dropped, "old");
  const bootstrap = deploy(true, true);
  const compiled = deploy(true);
  expect(compiled.status, compiled.output).toBe(0);
  expect(compiled).toEqual(bootstrap);
  expect(compiled.output).toContain(`→ [dry-run] rm -f ${dropped}\n`);
  expect(compiled.output).toContain(`→ [dry-run] cp ${ROOT}/shep/SHEP.md -> ${dest}/SHEP.md\n`);
  expect(readFileSync(dropped, "utf8")).toBe("old");
  expect(readdirSync(dest)).toEqual(["pi"]);
  expect(calls()).toBe("install shep probe\ninstall shep probe\ninstall shep copy\n");
});

linux("Shep prunes only pi and writes through a linked brief before installing the extensions", (ctx) => {
  const { dest, pi, calls, deploy } = shepPackage(ctx);
  mkdirSync(join(pi, "old"), { recursive: true });
  writeFileSync(join(pi, "old/inbox.ts"), "dropped");
  writeFileSync(join(dest, "notes"), "keep");
  writeFileSync(join(dest, "brief"), "before");
  symlinkSync("brief", join(dest, "BACKGROUND.md"));
  const result = deploy();
  expect(result.status, result.output).toBe(0);
  expect(result.output.split("\n").slice(0, 4)).toEqual(
    ["SHEP.md", "BACKGROUND.md", "pi/background.ts", "pi/inbox.ts"].map((rel) => `→ install: ${dest}/${rel}`),
  );
  expect(existsSync(join(pi, "old"))).toBe(false);
  expect(readFileSync(join(dest, "notes"), "utf8")).toBe("keep");
  expect(readFileSync(join(dest, "brief"))).toEqual(readFileSync(join(ROOT, "shep/BACKGROUND.md")));
  expect(calls()).toBe("install shep probe\ninstall shep copy\n");
});

linux("the compiled installer takes the deploying release's extension list, not every source file", (ctx) => {
  const { run, pi } = shepPackage(ctx);
  mkdirSync(pi, { recursive: true });
  writeFileSync(join(pi, "background.ts"), "retired");
  const result = run([
    "bash",
    "-c",
    `source "$ROOT/lib/common.sh"
     run_compiled install shep copy -- "$ROOT/shep" "$BERCAIL_SHARE_DIR/shep" questions.ts inbox.ts`,
  ]);
  expect(result.status, result.output).toBe(0);
  expect(result.output.trimEnd().split("\n").slice(-2)).toEqual([
    `→ install: ${pi}/questions.ts`,
    `→ install: ${pi}/inbox.ts`,
  ]);
  expect(readdirSync(pi).sort()).toEqual(["inbox.ts", "questions.ts"]);
});

linux("a failed Shep prune stops before copying and never retries in Bash", (ctx) => {
  const { dest, pi, calls, deploy, stub } = shepPackage(ctx);
  mkdirSync(pi, { recursive: true });
  writeFileSync(join(pi, "obsolete.ts"), "old");
  stub("rm", 'echo "cannot prune" >&2; exit 37');
  expect(deploy()).toEqual({ status: 37, output: "cannot prune\n" });
  expect(existsSync(join(dest, "SHEP.md"))).toBe(false);
  expect(calls()).toBe("install shep probe\ninstall shep copy\n");
});

linux("when pruning removes a brief's target, Shep lets cp recreate it in POSIX mode", (ctx) => {
  const { dest, pi, calls, deploy, env } = shepPackage(ctx);
  mkdirSync(pi, { recursive: true });
  writeFileSync(join(pi, "old"), "before");
  symlinkSync("pi/old", join(dest, "BACKGROUND.md"));
  env.POSIXLY_CORRECT = "1";
  const result = deploy();
  expect(result.status, result.output).toBe(0);
  expect(readFileSync(join(pi, "old"))).toEqual(readFileSync(join(ROOT, "shep/BACKGROUND.md")));
  expect(existsSync(join(pi, "background.ts"))).toBe(true);
  expect(calls()).toBe("install shep probe\ninstall shep copy\n");
});

for (const [kind, status] of [
  ["linked", 37],
  ["regular", 1],
] as const) {
  linux(`Shep preserves the diagnostic and status when cp fails on a ${kind} brief`, (ctx) => {
    const { dest, pi, calls, deploy, stub } = shepPackage(ctx);
    mkdirSync(dest, { recursive: true });
    const brief = join(dest, "BACKGROUND.md");
    if (kind === "linked") symlinkSync("brief", brief);
    writeFileSync(brief, "before");
    stub(
      "cp",
      `for arg; do case "$arg" in */shep/BACKGROUND.md) echo 'copy failure' >&2; exit 37;; esac; done
      exec /usr/bin/cp "$@"`,
    );
    expect(deploy()).toEqual({
      status,
      output: `→ install: ${dest}/SHEP.md\n→ install: ${brief}\ncopy failure\n`,
    });
    expect(readFileSync(brief, "utf8")).toBe("before");
    expect(existsSync(pi)).toBe(false);
    expect(calls()).toBe("install shep probe\ninstall shep copy\n");
  });
}

linux("Shep rejects a prune list that crosses a directory link before removing anything", (ctx) => {
  const { dest, pi, deploy, stub } = shepPackage(ctx);
  mkdirSync(pi, { recursive: true });
  writeFileSync(join(dest, "notes"), "keep");
  writeFileSync(join(pi, "old"), "old");
  symlinkSync("..", join(pi, "alias"));
  stub("find", `printf '%s\\0' "$1/old" "$1/alias/notes"`);
  expect(deploy()).toEqual({ status: 1, output: `error: unexpected path from find: ${pi}/alias/notes\n` });
  expect(readFileSync(join(dest, "notes"), "utf8")).toBe("keep");
  expect(readFileSync(join(pi, "old"), "utf8")).toBe("old");
});

linux("a raw byte in an obsolete Shep filename selects Bash before the prune", (ctx) => {
  const { pi, calls, deploy } = shepPackage(ctx);
  mkdirSync(pi, { recursive: true });
  const obsolete = Buffer.concat([Buffer.from(`${pi}/`), Buffer.from([0xff])]);
  writeFileSync(obsolete, "old");
  const result = deploy();
  expect(result.status, result.output).toBe(0);
  expect(existsSync(obsolete)).toBe(false);
  expect(readFileSync(join(pi, "inbox.ts"))).toEqual(readFileSync(join(ROOT, "shep/pi/inbox.ts")));
  expect(calls()).toBe("install shep probe\n");
});

it("a redeploy keeps the time of a file whose content it did not change, so only a changed file makes a Pi stale", (ctx) => {
  const { dir, env, share, processAt, deploy, staleJson } = piCode(ctx);
  const src = join(dir, "src");
  const pi = join(share, "shep/pi");
  const questions = join(src, "shep/pi/questions.ts");
  cpSync(join(ROOT, "shep"), join(src, "shep"), { recursive: true });
  env.INSTALL_SRC = src;
  deploy();
  for (const file of readdirSync(pi)) utimesSync(join(pi, file), 1500, 1500);
  processAt(101, 1, 2000, "t1", "pi", "-e", join(pi, "inbox.ts"));
  deploy();
  expect(staleJson()).toBe("[]\n");
  appendFileSync(questions, "// B\n");
  deploy();
  expect(JSON.parse(staleJson())).toMatchObject([{ changed: [join(pi, "questions.ts")] }]);
  // B arrived at 3000 and a Pi loaded it at 4000; back to A is a change for that Pi.
  utimesSync(join(pi, "questions.ts"), 3000, 3000);
  processAt(102, 1, 4000, "t2", "pi", "-e", join(pi, "inbox.ts"));
  copyFileSync(join(ROOT, "shep/pi/questions.ts"), questions);
  deploy();
  const stale: { pid: number; changed: string[] }[] = JSON.parse(staleJson());
  expect(stale.filter(({ pid }) => pid === 102)).toMatchObject([{ changed: [join(pi, "questions.ts")] }]);
});

it("a deploy replaces links and folders where its files go with files of its own, and leaves the links' targets alone", (ctx) => {
  const { dir, env, share, deploy } = piCode(ctx);
  const elsewhere = join(dir, "elsewhere");
  const pi = join(share, "shep/pi");
  const inbox = join(pi, "inbox.ts");
  const questions = join(pi, "questions.ts");
  mkdirSync(join(elsewhere, "pi"), { recursive: true });
  mkdirSync(dirname(pi), { recursive: true });
  env.INSTALL_SRC = ROOT;
  writeFileSync(join(elsewhere, "pi/inbox.ts"), "mine\n");
  writeFileSync(join(elsewhere, "questions.ts"), "mine\n");
  symlinkSync(join(elsewhere, "pi"), pi);
  deploy();
  expect(lstatSync(pi).isDirectory()).toBe(true);
  unlinkSync(questions);
  symlinkSync(join(elsewhere, "questions.ts"), questions);
  unlinkSync(inbox);
  mkdirSync(inbox);
  writeFileSync(join(inbox, "old.ts"), "");
  deploy();
  for (const file of [inbox, questions]) {
    expect(lstatSync(file).isFile()).toBe(true);
    expect(readFileSync(file)).toEqual(readFileSync(join(ROOT, "shep/pi", basename(file))));
  }
  expect(readFileSync(join(elsewhere, "pi/inbox.ts"), "utf8")).toBe("mine\n");
  expect(readFileSync(join(elsewhere, "questions.ts"), "utf8")).toBe("mine\n");
});
