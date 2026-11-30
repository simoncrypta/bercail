// The release smoke (release.yml), the same on every OS: the bercail on PATH
// answers `version` when spawned directly, as a Herdr mod's exec does, and
// when hc run starts it, as a desk does.
//   node packaging/smoke.mjs "bercail <version> windows-x64"
import { spawnSync } from "node:child_process";

const expected = process.argv[2];
const runs = [
  ["bercail", "version"],
  // No --rm: hc 0.1.22 prints nothing for a run it removes at once.
  ["hc", "run", "--", "bercail", "version"],
];
let failed = false;
for (const [command, ...args] of runs) {
  const run = spawnSync(command, args, { encoding: "utf8", timeout: 120_000 });
  const out = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim() || String(run.error ?? "(no output)");
  const ok = run.status === 0 && out.includes(expected);
  console.log(`${ok ? "ok" : "FAILED"}  ${command} ${args.join(" ")}\n${out}`);
  failed ||= !ok;
}
process.exitCode = failed ? 1 : 0;
