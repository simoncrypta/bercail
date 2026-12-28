// Each TypeScript test file: cut off from the desk it started from, as
// setup_suite.bash and isolate() do for bats. No hc, Herdr, bercail or beads
// variables, the same clock zone everywhere, and a HOME and XDG dirs of its own.
// Scratch and the temp dir are under that HOME too, never the real ones.
// No GIT_* variable either, and git stops at the temp dir: an inherited GIT_DIR
// sent fixtures' writes to the repo it named (bercail-m94t).
// Stand-ins on PATH fail the test that ran one: a real hc in this HOME starts
// a herdr-core that outlives the run (bercail-r1uj). Record only tool names;
// arguments can contain prompts or credentials.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach } from "vite-plus/test";

for (const key of Object.keys(process.env)) {
  if (/^(HC|HERDR|BERCAIL|BEADS|BD|HANDOFF|GIT)_/.test(key) || key === "BASH_ENV" || key === "EXA_API_KEY")
    delete process.env[key];
}
// mise shims run mise, which reads HOME once it moves below, and a test's shell
// drops them (tests/shell.ts): put the tools' own bin dirs on PATH first, as
// setup_suite.bash does, so a tool CI installs with mise (bd) is still found.
let bins = "";
try {
  bins = execFileSync("mise", ["bin-paths"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\n")
    .filter(Boolean)
    .join(":");
} catch {}
const home = mkdtempSync(join(tmpdir(), "bercail-vitest-"));
mkdirSync(join(home, "run"), { mode: 0o700 });
const escaped = join(home, "escaped");
mkdirSync(join(home, "bin"));
for (const [tool, env] of [
  ["hc", "HC_BIN"],
  ["herdr-app", "HERDR_APP_BIN"],
  ["gh"],
  ["gt"],
  ["origin"],
  ["entire"],
  ["pi"],
] as const) {
  const hint = env ? `set ${env} to a stand-in` : `put a stand-in for ${tool} first on PATH`;
  writeFileSync(
    join(home, "bin", tool),
    `#!/bin/sh\necho ${tool} >> "\${0%/*}/../escaped"\n` +
      `echo "tests/setup.ts: a test must not reach the real ${tool}; ${hint}" >&2\nexit 127\n`,
    { mode: 0o755 },
  );
}
// Nor the real 1Password: doctor's op read of the Exa key gets this one.
writeFileSync(join(home, "bin", "op"), '#!/bin/sh\necho "op: no 1Password in tests" >&2\nexit 1\n', { mode: 0o755 });
Object.assign(process.env, {
  TZ: "UTC",
  GIT_CEILING_DIRECTORIES: tmpdir(),
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local/state"),
  XDG_DATA_HOME: join(home, ".local/share"),
  XDG_CACHE_HOME: join(home, ".cache"),
  XDG_RUNTIME_DIR: join(home, "run"),
  BERCAIL_SCRATCH_ROOT: join(home, "scratch"),
  BERCAIL_TMP_ROOT: join(home, "system-tmp"),
  PATH: `${join(home, "bin")}:${bins ? `${bins}:` : ""}${process.env.PATH}`,
});

// After each test, and once more for the file's own afterAll hooks.
const noEscape = () => {
  if (!existsSync(escaped)) return;
  const calls = readFileSync(escaped, "utf8").trim();
  rmSync(escaped);
  throw new Error(`a test ran a tool from PATH, not a stand-in:\n${calls}`);
};
afterEach(noEscape);

afterAll(() => {
  try {
    noEscape();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
