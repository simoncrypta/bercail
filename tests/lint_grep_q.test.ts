// tests/lint_grep_q.sh on a planted bad file. CI runs it on the tree, which is
// clean, so only this shows the check still catches anything.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";

const lint = join(import.meta.dirname, "lint_grep_q.sh");

// The lint is bash, which Windows CI has none of.
it.skipIf(process.platform === "win32")("the grep -q lint fails a printf, echo or cat piped to grep -q or -m", () => {
  const planted = [
    "set -euo pipefail",
    `printf '%s' "$out" | grep -q x`,
    `if echo "$out" | grep -Fxq x; then :; fi`,
    `found="$(printf '%s\\n' "$a" | grep -m1 x)"`,
    `printf '%s' "$out" | grep -F --quiet x || exit 1`,
    `cat "$a" "$b" | grep -q x`,
  ].join("\n");
  const run = spawnSync("bash", [lint], { input: planted, encoding: "utf8" });
  expect(run.status).toBe(1);
  const reported = [...run.stderr.matchAll(/^[^:\n]+:(\d+):/gm)].map((m) => Number(m[1]));
  expect(reported).toEqual([2, 3, 4, 5, 6]);
});
