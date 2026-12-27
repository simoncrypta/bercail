// Vitest's globalSetup: a `vp test` run by hand is heavy work too, so it starts
// itself again as a job in the queue (bercail heavy) and ends with its status.
// tests/run.sh's Vitest is in a job already. TESTS_QUEUED: a run a test starts,
// whose BERCAIL_TEST_SLOT tests/setup.ts drops. No queue on Windows (no flock).
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export default function queue() {
  if (process.platform === "win32" || process.env.TESTS_QUEUED) return;
  const root = join(import.meta.dirname, "..");
  const held = spawnSync(process.execPath, [join(root, "tests/slots.ts"), "held"], { stdio: "inherit" });
  if (held.status === 3) {
    const vitest = [process.execPath, ...process.execArgv, ...process.argv.slice(1)];
    const job = spawnSync(join(root, "bin/bercail"), ["heavy", "--name", "vp test", "--", ...vitest], {
      stdio: "inherit",
    });
    process.exit(job.status ?? 1);
  }
  if (held.status !== 0) process.exit(held.status ?? 1);
  process.env.TESTS_QUEUED = "1";
}
