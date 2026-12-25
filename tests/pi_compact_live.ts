// Real Pi with an offline model, no subscriptions or API requests: a desk compacts between two turns of
// one request once it is past [bstack] compact_at, read by this checkout's bercail, and finishes the request.
// Usage: PI_FALLBACK_BIN=PI node tests/pi_compact_live.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pi = process.env.PI_FALLBACK_BIN || "pi";
const [first, second, third, last] = ["answer: 101000", "answer: 219000", "answer: 221000", "answer: last"];
const compacts = ["summary", "compacted: threshold"];
const cases = [
  { name: "default", want: [first, second, third, ...compacts, last] },
  { name: "set", config: "compact_at = 200000", want: [first, second, ...compacts, third, ...compacts, last] },
  { name: "off", config: "compact_at = 0", want: [first, second, third, last] },
  { name: "own-reserve", reserve: 900_000, want: [first, ...compacts, second, ...compacts, third, ...compacts, last] },
  { name: "judge", role: "judge", want: [first, second, third, last] },
];
const tmp = mkdtempSync(join(tmpdir(), "pi-compact-"));
try {
  for (const { name, config = "", reserve, role, want } of cases) {
    const dir = join(tmp, name);
    for (const folder of ["profile/extensions", "agent", "bin", ".config/bercail"])
      mkdirSync(join(dir, folder), { recursive: true });
    for (const file of ["fallback.ts", "model-pin.ts", "provider-error.ts"])
      copyFileSync(join(root, "bstack/pi/extensions", file), join(dir, "profile/extensions", file));
    symlinkSync(join(root, "bin/bercail"), join(dir, "bin/bercail"));
    writeFileSync(join(dir, ".config/bercail/config.toml"), `[bstack]\n${config}\n`);
    writeFileSync(
      join(dir, "agent/settings.json"),
      JSON.stringify({ compaction: { keepRecentTokens: 50, reserveTokens: reserve } }),
    );
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) if (/^(HC_|HERDR_|BERCAIL_|BEADS_|BD_|XDG_)/.test(key)) delete env[key];
    Object.assign(env, {
      HOME: dir,
      TMPDIR: dir,
      PI_CODING_AGENT_DIR: join(dir, "agent"),
      PI_OFFLINE: "1",
      PI_COMPACT_LOG: join(dir, "log"),
      PATH: `${dir}/bin:${process.env.PATH}`,
      ...(role ? { BERCAIL_ROLE: role } : {}),
    });
    const flags =
      "--offline --no-extensions --no-skills --no-prompt-templates --no-context-files --no-builtin-tools --no-mcp" +
      ` --no-approve --model fake/big --session ${dir}/session.jsonl -e ${dir}/profile/extensions/fallback.ts`;
    const result = spawnSync(
      pi,
      [...flags.split(" "), "-e", join(root, "tests/pi_compact_provider.ts"), "-p", "Do the work."],
      { env, cwd: dir, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
    );
    assert.match(result.stdout, /PI_COMPACT_OK/, `${name}: the request finishes; ${result.stderr}`);
    assert.deepEqual(readFileSync(join(dir, "log"), "utf8").trim().split("\n"), want, name);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
