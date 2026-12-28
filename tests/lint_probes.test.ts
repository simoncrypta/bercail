import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

function lintFixture() {
  const { dir, env, run, stub } = isolate();
  const verify = ".agents/skills/verify-bercail";
  for (const path of ["tests", verify, "node_modules/.bin", "lib", ".github/workflows"])
    mkdirSync(join(dir, path), { recursive: true });
  copyFileSync(join(import.meta.dirname, "lint.sh"), join(dir, "tests/lint.sh"));
  stub("git", "echo tests/lint.sh");
  stub("node", ":");
  stub("shellcheck", 'if [ "$1" = --version ]; then echo "version: $SHELLCHECK_VERSION"; else echo "linted $*"; fi');
  writeFileSync(join(dir, "lib/slots.sh"), "slot_enter() { :; }\n");
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "      SHELLCHECK_VERSION: 1.2.3\n");
  for (const path of [
    "tests/node_modules_fresh.sh",
    "tests/lint_grep_q.sh",
    "node_modules/.bin/vp",
    "node_modules/.bin/effect-tsgo",
  ])
    writeFileSync(join(dir, path), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return { dir, env, run, verify };
}

it.skipIf(process.platform === "win32")("lint requires CI's exact shellcheck version even under BASH_ENV", () => {
  const { dir, env, run } = lintFixture();
  env.BASH_ENV = join(dir, "bash_env");
  writeFileSync(env.BASH_ENV, "shellcheck() { echo 'version: 1.2.3'; }\n");

  const wrong = run(["bash", "tests/lint.sh"], { env: { SHELLCHECK_VERSION: "1.2.30" } });
  expect(wrong.status, wrong.output).toBe(1);
  expect(wrong.output).toContain("shellcheck@1.2.3 --");
  expect(wrong.output).not.toContain("linted");
  const right = run(["bash", "tests/lint.sh"], { env: { SHELLCHECK_VERSION: "1.2.3" } });
  expect(right.status, right.output).toBe(0);
  expect(right.output).toContain("linted -x -S warning tests/lint.sh");
});

it.skipIf(process.platform === "win32")("lint refuses core-dumping probes in tests and the verify skill", () => {
  const { dir, run, verify } = lintFixture();
  // Only text for grep. Build the probes here so this file itself passes lint.
  const signals = "QUIT ILL TRAP ABRT BUS FPE SEGV XCPU XFSZ SYS 3 4 5 6 7 8 11 24 25 31 SIGABRT".split(" ");
  const scripts = signals.map((s) => `if bad; then kill -${s} $$; fi`);
  const signal = "SIGSEGV";
  scripts.push(`const script = '#!/bin/sh\\nkill -s ${signal} $$';`, `kill -s "${signal}" $$`, `kill '-${signal}' $$`);
  const safe = "kill -KILL $$; kill -TERM $$; kill -9 $$; kill -30 $$";
  writeFileSync(join(dir, "tests/example.ts"), [...scripts, safe].join("\n"));
  const limits = ["-f", "-v", "-c", "-S -H -f", '"-f"'].map((flags) => `ulimit ${flags} 1`);
  writeFileSync(join(dir, verify, "run.sh"), [...limits, "ulimit -Sn 32"].join("\n"));

  const { status, output } = run(["bash", "tests/lint.sh"]);
  expect(status, output).toBe(1);
  const reported = [...output.matchAll(/^([^:\n]+):(\d+):/gm)].map(([match]) => match);
  expect(reported.sort()).toEqual(
    [
      ...limits.map((_, i) => `${verify}/run.sh:${i + 1}:`),
      ...scripts.map((_, i) => `tests/example.ts:${i + 1}:`),
    ].sort(),
  );
  expect(output).toContain("SIGKILL");
});
