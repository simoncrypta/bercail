import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vite-plus/test";
import { isolate, ROOT } from "./shell.ts";

function fixture() {
  const { dir, home, env, run, needNode } = isolate();
  needNode();
  env.BERCAIL_PROC_DIR = "/proc";
  env.BERCAIL_TMP_ROOT = join(dir, "absent"); // Skip the unrelated old-file sweep.
  const cli = join(ROOT, "bin/bercail");
  const pid = run(["bash", "-c", 'echo "$$"']).output.trim();
  const made = run([cli, "scratch", "dir", pid]);
  expect(made.status, made.output).toBe(0);
  const folder = join(env.BERCAIL_SCRATCH_ROOT!, pid);
  expect(made.output.trim()).toBe(folder);
  const lease = join(env.BERCAIL_SCRATCH_ROOT!, `.${pid}`);
  const inside = join(folder, "b");
  const outside = `${folder}-other`;
  mkdirSync(join(inside, "tmp"), { recursive: true, mode: 0o700 });
  mkdirSync(outside, { mode: 0o700 });

  async function program(cwd: string, extra: NodeJS.ProcessEnv = {}, term = "") {
    // A trapped TERM interrupts read. Keep waiting for EOF so teardown never signals a saved pid.
    const script = `trap '' HUP
      ${term}
      echo ready
      while read -r || (( $? > 128 )); do :; done`;
    const child = spawn("bash", ["-c", script, "private-argument"], {
      cwd,
      env: { ...env, ...extra },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = once(child, "exit").then(() => performance.now());
    onTestFinished(async () => {
      child.stdin.end();
      await exited;
    });
    const ready = once(child.stdout, "data").then(([data]) => String(data));
    expect(await Promise.race([ready, exited])).toBe("ready\n");
    return { child, exited };
  }

  async function sweep(...args: string[]) {
    const { stdout, stderr } = await promisify(execFile)(cli, ["scratch", "sweep", ...args], { cwd: dir, env });
    return stdout + stderr;
  }
  return { home, folder, lease, inside, outside, program, sweep };
}

it.runIf(process.platform === "linux")("sweep ends programs by cwd or Herdr socket, not a shared prefix", async () => {
  const { folder, lease, inside, outside, program, sweep } = fixture();
  const { child: cwd } = await program(inside, { TMPDIR: join(inside, "tmp") });
  const { child: socket } = await program(outside, { HC_TERMINAL_SOCKET: join(inside, "core.sock") });
  const { child: other } = await program(outside, { HC_TERMINAL_SOCKET: join(outside, "core.sock") });
  symlinkSync(outside, join(inside, "link"));
  const { child: linked } = await program(outside, { HC_TERMINAL_SOCKET: join(inside, "link/core.sock") });

  expect(await sweep("--dry-run")).toContain(`would remove ${folder}`);
  expect(existsSync(folder) && existsSync(lease)).toBe(true);
  for (const child of [cwd, socket, other, linked]) expect([child.exitCode, child.signalCode]).toEqual([null, null]);

  const output = await sweep();
  expect(existsSync(folder) || existsSync(lease), output).toBe(false);
  for (const child of [other, linked]) expect([child.exitCode, child.signalCode]).toEqual([null, null]);
  expect([cwd.signalCode, socket.signalCode], output).toEqual(["SIGTERM", "SIGTERM"]);
  for (const child of [cwd, socket]) expect(output).toContain(`process ${child.pid} (bash)`);
  expect(output).not.toContain("private-argument");
});

it.runIf(process.platform === "linux")("after five seconds sweep kills only programs still inside", async () => {
  const { home, folder, lease, inside, program, sweep } = fixture();
  const { child: stayed, exited } = await program(inside, {}, `trap ': >"$HOME/term"' TERM`);
  const { child: moved } = await program(inside, {}, `trap 'cd "$HOME"' TERM`);

  const start = performance.now();
  const output = await sweep();
  expect(existsSync(folder) || existsSync(lease), output).toBe(false);
  expect(stayed.signalCode, output).toBe("SIGKILL");
  expect(existsSync(join(home, "term"))).toBe(true);
  expect((await exited) - start).toBeGreaterThanOrEqual(5000);
  expect(output).toContain(`process ${stayed.pid} (bash)`);
  expect([moved.exitCode, moved.signalCode]).toEqual([null, null]);
  expect(readlinkSync(`/proc/${moved.pid}/cwd`)).toBe(home);
  expect(output).not.toContain(`process ${moved.pid} (bash)`);
});

it.runIf(process.platform === "linux")("a lease replaced during TERM prevents KILL and removal", async () => {
  const { folder, lease, inside, program, sweep } = fixture();
  const { child } = await program(inside, { LEASE: lease }, `trap 'mv "$LEASE" "$LEASE.saved" && : >"$LEASE"' TERM`);

  const output = await sweep();
  expect(existsSync(`${lease}.saved`), output).toBe(true);
  expect([child.exitCode, child.signalCode]).toEqual([null, null]);
  expect(existsSync(folder) && existsSync(lease)).toBe(true);
  expect(output).not.toContain(`process ${child.pid} (bash)`);
});
