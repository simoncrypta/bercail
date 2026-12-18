// The shared runner of the tests/land_card*.test.ts files: the land card, bercail
// land ask and land run (src/landCard.ts), moved from tests/land_card.bats and
// tests/land_card_stops.bats under the same names: one pick commits, pushes a CI
// branch, waits for CI, pushes the trunk, cleans up the desk, syncs the main
// checkout and closes the job, and every way the chain stops or ask refuses. Each
// case is a bash function in tests/land_card_cases.bash, run in a temp HOME on
// tests/land_card.bash's fixture: a main checkout whose origin is a bare repo
// behind a stand-in ssh, a desk worktree with a described staged change, and
// stand-ins for gh, hc, bd and the Herdr app. land runs in the compiled bercail,
// as bin/bercail runs it; LAND_VIA_BASH=1 runs the same cases against
// lib/land.sh's cmd_land instead, as the port was checked. tests/land_card.bats
// keeps one chain through bin/bercail. The cases are split over files so that
// tests/plan.sh can deal them to different CI shards: together they took about
// 700 seconds on CI in one file.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { describe, expect, it } from "@effect/vitest";

const ROOT = join(import.meta.dirname, "..");
const VIA_BASH = process.env.LAND_VIA_BASH === "1";
// A chain runs the compiled bercail and the ledger's CLI a few dozen times: a minute, not
// seconds, and twice that on a CI shard whose Vitest workers run two of these files at once.
const SLOW = 480_000;

// [name, function, and "compiled" where the port handles a damaged read or Ctrl-C differently].
export type Case = readonly [string, string, "compiled"?];

// FN in tests/land_card_cases.bash, set up as bats sets up a test of NAME in FILE:
// its status (200 for a skip) and everything it printed.
const runCase = (file: string, name: string, fn: string) =>
  new Promise<{ status: number; out: string }>((resolve) => {
    const dir = mkdtempSync(join(tmpdir(), "land-card-"));
    mkdirSync(join(dir, "test"));
    const script = String.raw`set -eE -o pipefail
export BATS_TEST_TMPDIR="$1/test" BATS_RUN_TMPDIR="$1/run" BATS_TEST_DIRNAME="$2/tests"
export BATS_TEST_FILENAME="$2/tests/$5" BATS_TEST_DESCRIPTION="$3"
skip() { printf 'skip: %s\n' "$*"; exit 200; }
load() { source "$BATS_TEST_DIRNAME/$1.bash"; }
load test_helper
load land_card
land_tools
isolate
for tool in pi ssh gh bd; do
  if command -v "$tool"; then fail "land fixture reaches $tool without a stand-in"; fi
done
land_setup
load land_card_cases
land_mode
"$4"`;
    const child = spawn("bash", ["-c", script, "bash", dir, ROOT, name, fn, file], {
      cwd: dir,
      env: {
        // land_tools takes only real binaries from this path, including the Node running Vitest.
        PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}`,
        HOME: dir,
        NODE_COMPILE_CACHE: join(dir, "node-compile-cache"),
        TZ: "UTC",
        LC_ALL: "C.UTF-8",
        CI: process.env.CI,
        LAND_VIA_BASH: VIA_BASH ? "1" : "",
        // tests/run.sh's bundle, which bin/bercail runs in place of src (lib/common.sh).
        TESTS_BUNDLE: process.env.TESTS_BUNDLE,
        TESTS_BUNDLE_OF: process.env.TESTS_BUNDLE_OF,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.on("error", (error) => (out += error.message));
    child.on("close", (code, signal) => {
      // A trust test leaves a folder of mode 500 if it failed in between.
      const state = join(dir, "test/home/.local/state/bercail");
      if (existsSync(state)) chmodSync(state, 0o700);
      rmSync(dir, { recursive: true, force: true });
      resolve({ status: code ?? 128, out: signal ? `${out}\nkilled by ${signal}` : out });
    });
  });

// Registers CASES as the importing FILE's tests, run concurrently.
export const landCards = (file: string, cases: ReadonlyArray<Case>) =>
  // bash, git, jq and flock build the fixture; none is on the Windows CI job.
  describe.skipIf(process.platform === "win32").concurrent("land card", () => {
    for (const [name, fn, only] of cases) {
      it.skipIf(only === "compiled" && VIA_BASH)(
        name,
        async ({ skip }) => {
          const ran = await runCase(basename(file), name, fn);
          if (ran.status === 200 && ran.out.startsWith("skip: ")) {
            skip(ran.out.trim());
          }
          expect(ran.status, ran.out).toBe(0);
        },
        SLOW,
      );
    }
  });
