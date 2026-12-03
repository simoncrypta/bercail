// Shep keeps the desk follower (`bercail notify run`, the hidden hc terminal
// bercail-notify) running: every desk event, a background Shep's finish
// included, comes from it. The desk mod keeps it only once a Herdr window has
// shown a desk, which may never happen after a reboot that brings Shep back in
// the Shep view. So once a minute while Shep runs, start it when none is live.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";

const NAME = "bercail-notify";
const EVERY_MS = 60000;
// The desk mod's own command (bercail/mods/bercail-desk/main.js, KEPT).
const RUN =
  'command -v bercail >/dev/null || PATH="$HOME/.local/bin:$HOME/.local/share/mise/shims:$PATH"; exec bercail notify run';

function hc(bin: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 15000 }, (err, stdout) => resolve({ ok: !err, out: String(stdout) }));
  });
}

// Start the follower unless hc has it live. Two keepers may race to start it:
// hc refuses a second live terminal with the same name.
async function keepFollower(bin: string): Promise<void> {
  const got = await hc(bin, ["get", NAME, "--json"]);
  try {
    if (got.ok && JSON.parse(got.out).state === "live") return;
  } catch {}
  await hc(bin, [
    "run",
    "--bg",
    "--no-parent",
    "--no-notify",
    "--rm",
    "--name",
    NAME,
    "--label",
    "bercail.role=notify",
    "bash",
    "-lc",
    RUN,
  ]);
}

export default function (pi: ExtensionAPI) {
  const bin = process.env.HC_BIN || "hc";
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<void> | null = null;
  const check = () => (running ??= keepFollower(bin).finally(() => (running = null)));
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  pi.on("session_start", () => {
    stop();
    timer = setInterval(check, EVERY_MS);
    timer.unref?.();
    void check();
  });
  pi.on("session_shutdown", stop);
}
