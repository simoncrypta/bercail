// tests/lint_grep_q.sh on a planted bad file. CI runs it on the tree, which is
// clean, so only this shows the check still catches anything.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { isolate } from "./shell.ts";

const lint = join(import.meta.dirname, "lint_grep_q.sh");

// The lint is bash, which Windows CI has none of.
it.skipIf(process.platform === "win32")("lint rejects any producer piped to grep -q or -m", () => {
  const planted = [
    "set -euo pipefail",
    `printf '%s' "$out" | grep -q x`,
    `if echo "$out" | grep -Fxq x; then :; fi`,
    `found="$(printf '%s\\n' "$a" | grep -m1 x)"`,
    `printf '%s' "$out" | grep -F --quiet x || exit 1`,
    `cat "$a" "$b" | grep -q x`,
    `git -C "$top" show HEAD:AGENTS.md | grep -qF "$marker"`,
    `list_files|grep -Eq x`,
    `seq 1 100000 | grep -F -e 1 -q`,
    `list_files |& grep --color=never -qE x`,
    `seq 1 100000 | grep --binary-files text -q 1`,
    `list_files | grep --regexp='hello world' -q`,
    `list_files | grep -Fe"hello world" -q`,
    `list_files | grep -Fe'hello -q' >/dev/null`,
    `seq 1 100000 | grep -- -q >/dev/null`,
    `list_files | grep -Fe -q >/dev/null`,
    `list_files | grep --regexp -q >/dev/null`,
    `check || grep -q x file`,
    `git show HEAD:AGENTS.md | grep -F "$marker" >/dev/null`,
  ].join("\n");
  const run = spawnSync("bash", [lint], { input: planted, encoding: "utf8" });
  expect(run.status).toBe(1);
  const reported = [...run.stderr.matchAll(/^[^:\n]+:(\d+):/gm)].map((m) => Number(m[1]));
  expect(reported).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
});

it.skipIf(process.platform === "win32")("lint reads shell files whose names look like assignments", () => {
  const { dir, run } = isolate();
  writeFileSync(join(dir, "generated=lint.sh"), "git show | grep -q x\n");
  const { status, output } = run(["bash", lint, "generated=lint.sh"]);
  expect(status).toBe(1);
  expect(output).toContain("generated=lint.sh:1:");
});
