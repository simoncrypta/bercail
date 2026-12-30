// Bound review's remote reads and transfers, without contacting a forge.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate, ROOT, writeJson } from "./shell.ts";

function fixture(ctx: TestContext) {
  const shell = isolate();
  shell.need(ctx, "timeout");
  const { dir, env } = shell;
  const log = join(dir, "gh.log");
  const pid = join(dir, "gh.pid");
  const result = join(dir, "result");
  Object.assign(env, { GH_LOG: log, GH_PID: pid, GH_EXPIRED: join(dir, "gh.expired"), REVIEW_RESULT: result });
  writeFileSync(
    join(dir, "bin/gh"),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"$GH_LOG"
# Discovery's trunk lookup answers, so its walk reaches pr list.
[[ "$1 \${2:-}" != "repo view" ]] || { printf '{"defaultBranchRef":{"name":"main"}}\\n'; exit 0; }
if [[ "\${GH_HANG:-}" == 1 ]]; then
  printf '%s\\n' "$$" >"$GH_PID"
  sleep 8 &
  wait "$!" && : >"$GH_EXPIRED"
fi
printf 'stdout\\n'
printf 'stderr\\n' >&2
exit "\${GH_EXIT:-0}"
`,
    { mode: 0o755 },
  );

  // Only the inner deadline leaves a result. Allow slow Node startup outside gh's 8s bound.
  const call = (...args: string[]) => [
    "30",
    "bash",
    "-c",
    `source "$ROOT/lib/common.sh"
     source "$ROOT/lib/git-backend.sh"
     rc=0
     "$@" || rc=$?
     [[ ! -e "$GH_EXPIRED" ]] || exit 125
     echo "$rc" >"$REVIEW_RESULT"
     exit "$rc"`,
    "review",
    ...args,
  ];
  function hung(args: string[], expected: number, command: RegExp | string, cwd = dir) {
    shell.needCompiled(ctx);
    env.GH_HANG = "1";
    const probe = join(ROOT, "tests/review_source_probe.ts");
    const { status, output } = shell.run(["timeout", ...call("node", probe, ...args)], { cwd });
    expect(status, output).toBe(expected);
    expect(readFileSync(result, "utf8")).toBe(`${expected}\n`);
    expect(readFileSync(log, "utf8")).toMatch(command);
    expect(() => process.kill(Number(readFileSync(pid, "utf8")), 0)).toThrowError(
      expect.objectContaining({ code: "ESRCH" }),
    );
    return output;
  }
  return { ...shell, call, hung, result };
}

it("stops a hung PR view at the read deadline", (ctx) => {
  const { dir, hung } = fixture(ctx);
  hung(["view", "github.com/acme/repo", dir, "1", "7"], 124, /^pr view 7 -R github\.com\/acme\/repo --json .*$/m);
});

it("abandons stack discovery when the parent lookup hangs", (ctx) => {
  const { dir, hung } = fixture(ctx);
  const entry = join(dir, "pr.json");
  writeJson(entry, { number: 7, baseRefName: "feature", headRefName: "next" });
  hung(["discover", "github.com/acme/repo", entry, "", "", "gh", "1", "1"], 1, /^pr list --head feature /m);
});

it("stops a hung clone at the transfer deadline", (ctx) => {
  const { home, hung } = fixture(ctx);
  const output = hung(
    ["clone-source", "github.com", "acme", "repo", "gh", "1"],
    1,
    /^repo clone github\.com\/acme\/repo .+\/Work\/[^/]+\/source -- --quiet$/m,
  );
  expect(output).toContain(`error: could not clone github.com/acme/repo to ${home}/Work/repo`);
});

it("names the branch whose lookup timed out", (ctx) => {
  const { dir, hung, run, need } = fixture(ctx);
  need(ctx, "git");
  const repo = join(dir, "repo");
  expect(run(["git", "init", "-q", repo]).status).toBe(0);
  const lookup = /^pr list --head topic --state open --limit 20 --json number,url$/m;
  expect(hung(["entry", "topic", dir, "1"], 1, lookup, repo)).toBe("error: gh pr list --head topic failed\n");
});

it("preserves bounded gh's stdout, stderr and nonzero exit", (ctx) => {
  const { dir, env, call, result } = fixture(ctx);
  env.GH_EXIT = "17";
  const out = spawnSync("timeout", call("_git_backend_bounded", "1", "gh", "pr", "view", "7"), {
    cwd: dir,
    env,
    encoding: "utf8",
  });
  expect(out).toMatchObject({ status: 17, stdout: "stdout\n", stderr: "stderr\n" });
  expect(readFileSync(result, "utf8")).toBe("17\n");
});
