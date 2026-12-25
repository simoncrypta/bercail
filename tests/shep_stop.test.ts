import { existsSync, readdirSync, statSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, onTestFinished, type TestContext, vi } from "vite-plus/test";
import { cli, read, shep } from "./shep.ts";
import { isolate } from "./shell.ts";

// Pi hangs after a provider switch. Its helper is outside its process group.
// On request a second, orphaned process holds Pi's TMPDIR briefly after it dies.
const stuck = `exec bash <<'BASH'
trap 'date +%s%N >>"$PIDS.term"; [[ -z "$ORPHAN_ON_TERM" ]] || (setsid bash -c "while kill -0 $$; do sleep 0.05; done 2>/dev/null; sleep 0.5; exit" &)' TERM
trap '' HUP
printf '{"type":"session","id":"s1"}\\n{"type":"message","text":"kept"}\\n' >"$BERCAIL_SHEP_STATE/pi-sessions/s1.jsonl"
setsid sleep 300 &
printf '%s' "$TMPDIR" >"$PIDS.tmpdir"
echo "$$ $!" >"$PIDS"
while :; do sleep 0.1; done
BASH`;

function alive(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw e;
  }
}

async function goneWithin(seconds: number, ...pids: number[]) {
  await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: seconds * 1000, interval: 100 });
}

async function startRun(ctx: TestContext, mode: "stuck" | "orphan" | "no-ps" | "exits" = "stuck") {
  const { dir, state, start, env, need, pi, stub } = shep(ctx);
  const file = join(dir, "pids");
  env.PIDS = file;
  env.BERCAIL_SHEP_STOP_GRACE = mode === "exits" ? "5" : "2";
  if (mode === "exits") {
    pi(`trap 'exit 0' TERM
      echo "$$" >"$PIDS"
      while :; do sleep 0.1; done`);
  } else {
    need(ctx, "setsid");
    env.ORPHAN_ON_TERM = mode === "orphan" ? "1" : "";
    // A ps that fails slowly: the grace must still start at Pi's TERM.
    if (mode === "no-ps") stub("ps", "sleep 2.5; exit 1");
    pi(stuck);
  }
  // The helper can survive the launcher's group, notably without ps. Only kill
  // this run's processes: the kernel may already have reused a pid.
  onTestFinished(() => {
    if (!existsSync(file)) return;
    for (const pid of read(file).trim().split(" ")) {
      try {
        if (read(`/proc/${pid}/environ`).split("\0").includes(`PIDS=${file}`)) process.kill(Number(pid), "SIGKILL");
      } catch (e) {
        if (!["ENOENT", "ESRCH"].includes((e as NodeJS.ErrnoException).code!)) throw e;
      }
    }
  });
  // Allow 5s plus 5s per full machine's worth of load, up to 20s. On CI a
  // burst can slow startup before it shows in the one-minute average.
  const scale = Math.min(4, Math.max(process.env.CI ? 2 : 1, 1 + Math.floor(loadavg()[0]! / availableParallelism())));
  const child = start([...cli, "run"]);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  const deadline = performance.now() + 5000 * scale;
  while (!statSync(file, { throwIfNoEntry: false })?.size) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`shep run exited before Pi started: ${output}`);
    if (performance.now() >= deadline) throw new Error(`the fake Pi never started in ${5 * scale}s: ${output}`);
    await delay(100);
  }
  const pids = read(file).trim().split(" ").map(Number);
  expect(pids).toHaveLength(mode === "exits" ? 1 : 2);
  const pid = pids[0]!;
  async function stop() {
    const start = performance.now();
    child.kill("SIGTERM");
    if (mode === "no-ps") await goneWithin(10, child.pid!, pid);
    else await goneWithin(8, child.pid!);
    const elapsed = performance.now() - start;
    const gone = Date.now();
    if (mode !== "no-ps") await goneWithin(1, ...pids);
    expect(child.exitCode, output).toBe(143);
    return { elapsed, gone, output };
  }
  return { stop, file, pid, pids, group: -child.pid!, state, root: env.BERCAIL_SCRATCH_ROOT!, stub };
}

it("a stop force-kills a Pi that ignores SIGTERM after the grace, with its helper, and keeps its session", async (ctx) => {
  const { stop, pid, pids, state } = await startRun(ctx);
  const session = join(state, "pi-sessions/s1.jsonl");
  const before = read(session);
  const { elapsed, output } = await stop();
  expect(elapsed).toBeGreaterThanOrEqual(2000);
  expect(elapsed).toBeLessThan(4500);
  expect(output).toMatch(new RegExp(`force-kill.*pids .*\\b${pid}\\b`));
  expect(output).toMatch(new RegExp(`\\b${pids[1]}\\b`));
  expect(output).not.toMatch(/Press Enter|Killed/);
  expect(read(session)).toBe(before);
});

it("a stop on Shep's scratch TMPDIR still force-kills Pi and its helper, then removes the folder", async (ctx) => {
  const { stop, file, root, pid } = await startRun(ctx, "orphan");
  const tmp = read(`${file}.tmpdir`);
  expect(tmp).toBe(join(root, basename(tmp)));
  expect(basename(tmp)).toMatch(/^\d+$/);
  expect(statSync(tmp).isDirectory()).toBe(true);
  const { output } = await stop();
  expect(output).toMatch(new RegExp(`force-kill.*pids .*\\b${pid}\\b`));
  expect(read(`${file}.term`)).not.toBe("");
  expect(existsSync(tmp)).toBe(false);
  expect(existsSync(join(root, `.${basename(tmp)}`))).toBe(false);
});

it("a second TERM while Shep checks its scratch folder does not keep the folder", async (ctx) => {
  const { stop, file, root, stub, group } = await startRun(ctx, "exits");
  expect(readdirSync(root)).not.toEqual([]);
  // This check takes back the signal's default action, as Node does, then sends
  // the group its second one.
  const second = `kill -TERM -- "${group}" 2>/dev/null && echo sent >"$PIDS.second"; exec "${process.execPath}" "$@"`;
  stub("node", `exec env --default-signal=HUP,INT,TERM bash -c '${second}' _ "$@"`);
  await stop();
  expect(read(`${file}.second`)).toBe("sent\n");
  expect(readdirSync(root)).toEqual([]);
});

it("a stop still kills a stuck Pi and its helper after hc kill has killed bercail's process group", async (ctx) => {
  const { group, pids } = await startRun(ctx);
  // The signals and intervals hc kill sends the terminal's process group.
  process.kill(group, "SIGHUP");
  await delay(500);
  process.kill(group, "SIGTERM");
  await delay(500);
  process.kill(group, "SIGKILL");
  await goneWithin(5, ...pids);
});

it("without ps, a stop still gives a stuck Pi the grace, then force-kills it and says so", async (ctx) => {
  const { stop, file, pid } = await startRun(ctx, "no-ps");
  const { output, gone } = await stop();
  // Pi notes TERM up to 0.1s late, between sleeps.
  const term = Number(read(`${file}.term`).split("\n")[0]) / 1e6;
  expect(term).toBeGreaterThan(0);
  expect(gone - term).toBeGreaterThanOrEqual(1800);
  expect(output).toMatch(new RegExp(`force-kill.*pids ${pid}\\b`));
});

it("a stop signals no pid that ps shows with another start time", () => {
  const { stub, run, env, dir } = isolate();
  // After the grace 400 has a new start time and a new child, 402. Only 401 is still ours.
  stub(
    "ps",
    `case "$*" in
    *ppid*) if [ ! -e "$PS_SEEN" ]; then
      : >"$PS_SEEN"
      printf '400 1 S Fri Nov 20 10:00:00 2026\\n401 400 S Fri Nov 20 10:00:01 2026\\n'
    else
      printf '400 1 S Fri Nov 20 10:00:09 2026\\n402 400 S Fri Nov 20 10:00:10 2026\\n401 1 S Fri Nov 20 10:00:01 2026\\n'
    fi;;
    *) printf '400 S Fri Nov 20 10:00:09 2026\\n401 S Fri Nov 20 10:00:01 2026\\n402 S Fri Nov 20 10:00:10 2026\\n';;
  esac`,
  );
  env.PS_SEEN = join(dir, "seen");
  env.BERCAIL_SHEP_STOP_GRACE = "0";
  const result = run([
    "bash",
    "-euo",
    "pipefail",
    "-c",
    `source "$ROOT/lib/shep.sh"
    kill() { echo "$*" >>kills; }
    _shep_pi_stop 400 >/dev/null
    cat kills`,
  ]);
  expect(result).toEqual({ status: 0, output: "-TERM 400\n-KILL 401\n" });
});

it("a stop grace that is not a plain decimal number of seconds is 5s", () => {
  const { run, env } = isolate();
  for (const value of ["08", "typo", "-1", "", "0"]) {
    env.BERCAIL_SHEP_STOP_GRACE = value;
    expect(
      run(["bash", "-euo", "pipefail", "-c", 'source "$ROOT/lib/shep.sh"; echo "$SHEP_STOP_GRACE"']),
      value,
    ).toEqual({ status: 0, output: value === "0" ? "0\n" : "5\n" });
  }
});

it("a stop ends a Pi that exits on SIGTERM at once, without a force-kill", async (ctx) => {
  const { stop } = await startRun(ctx, "exits");
  const { elapsed, output } = await stop();
  expect(elapsed).toBeLessThan(2000);
  expect(output).toBe("");
});
