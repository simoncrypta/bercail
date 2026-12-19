import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

async function fixture() {
  const { dir, bin, env: setup, source } = shellChild();
  const layout = join(dir, "home/.config/worktrunk");
  mkdirSync(layout, { recursive: true });
  const list = join(dir, "wt-list.json");
  const wt = join(dir, "wt.log");
  const git = join(dir, "git.log");
  const herdr = join(dir, "herdr.log");
  const input = join(dir, "fzf-in");
  Object.assign(setup, {
    PATH: `${bin}:${setup.PATH}`,
    WT_LIST_FILE: list,
    WT_LOG: wt,
    GIT_LOG: git,
    HERDR_LOG: herdr,
    FZF_INPUT: input,
    FZF_SELECT: "",
    FZF_STATUS: "0",
    WT_LIST_STATUS: "0",
    WT_SWITCH_STATUS: "0",
    WT_REMOVE_STATUS: "0",
    ATTACH_STATUS: "0",
    GIT_BRANCH: "other",
    GIT_SWITCH_STATUS: "0",
  });
  for (const file of [wt, git, herdr]) writeFileSync(file, "");
  // Schema 1 is a bare array. Schema 2 nests paths under items[].worktree.
  writeFileSync(list, '[{"branch":"main","path":"/repo"},{"branch":"feat","path":"/repo.feat"}]\n');
  writeFileSync(
    join(layout, "herdr-layout.sh"),
    `wt_herdr_attach() {
  printf 'attach %s\\n' "$1" >>"$HERDR_LOG"
  printf 'attach %s\\n' "$1"
  return "\${ATTACH_STATUS:-0}"
}
wt_herdr_layout_close() { printf 'close %s %s\\n' "$1" "$2" >>"$HERDR_LOG"; }
_wt_generate_session_name() { basename "$1"; }
`,
  );
  function script(name: string, body: string) {
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o777 });
  }
  script(
    "wt",
    `printf '%s\\n' "$*" >>"$WT_LOG"
case "$1" in
  list)
    [[ "$*" == "list --format=json" ]] || exit 1
    cat "$WT_LIST_FILE"
    exit "$WT_LIST_STATUS"
    ;;
  switch) exit "$WT_SWITCH_STATUS" ;;
  remove) exit "$WT_REMOVE_STATUS" ;;
  *) exit 1 ;;
esac`,
  );
  script(
    "git",
    `printf '%s\\n' "$*" >>"$GIT_LOG"
case "$1" in
  branch) printf '%s\\n' "\${GIT_BRANCH:-other}" ;;
  rev-parse) ;;
  show-ref) exit 0 ;;
  ls-remote) exit 1 ;;
  symbolic-ref) printf '%s\\n' 'refs/remotes/origin/main' ;;
  switch) exit "\${GIT_SWITCH_STATUS:-0}" ;;
  *) exit 1 ;;
esac`,
  );
  script(
    "fzf",
    `cat >"$FZF_INPUT"
[[ -s "$FZF_INPUT" && -n "\${FZF_SELECT:-}" ]] || exit 1
grep -Fxq "$FZF_SELECT" "$FZF_INPUT" || exit 1
printf '%s\\n' "$FZF_SELECT"
exit "$FZF_STATUS"`,
  );
  const { run: capture, ok, env, localOut } = await source('source "$ROOT/config/shell/bercail.inc.sh"');
  function setList(json: string, status = 0) {
    writeFileSync(list, `${json}\n`);
    env.WT_LIST_STATUS = String(status);
  }
  const run = (...args: string[]) => capture('"$@"', ...args);
  return { run, ok, env, localOut, root: setup.ROOT, setList, list, wt, git, herdr, input };
}

it("wts opens the space of the worktree worktrunk lists for the branch", async () => {
  const { run } = await fixture();
  expect(await run("wts", "feat")).toEqual({ status: 0, output: "attach /repo.feat" });
});

it("wts opens the space when worktrunk prints a schema 2 envelope", async () => {
  const { run, setList } = await fixture();
  setList(
    '{"schema":2,"items":[{"branch":"feat","worktree":{"path":"/repo.feat"}},{"branch":null,"worktree":{"path":"/det"}}]}',
  );
  expect(await run("wts", "feat")).toEqual({ status: 0, output: "attach /repo.feat" });
});

it("wts says so when worktrunk lists no worktree for the branch", async () => {
  const { run, setList } = await fixture();
  expect(await run("wts", "gone")).toEqual({ status: 1, output: "Worktree not found: gone" });
  setList(
    '{"schema":2,"items":[{"branch":"main","worktree":{"path":"/repo"}},{"branch":"only"},{"branch":null,"worktree":{"path":"/det"}}]}',
  );
  expect(await run("wts", "gone")).toEqual({ status: 1, output: "Worktree not found: gone" });
  expect(await run("wts", "only")).toEqual({ status: 1, output: "Worktree not found: only" });
});

it("an empty worktree list is a missing branch, not an unreadable list", async () => {
  const { run, setList } = await fixture();
  for (const json of ["[]", '{"schema":2,"items":[]}']) {
    setList(json);
    expect(await run("wts", "gone")).toEqual({ status: 1, output: "Worktree not found: gone" });
  }
});

it("wts keeps spaces and shell characters in the worktree path", async () => {
  const { run, setList } = await fixture();
  const path = " /repo/my feat;$(echo pwned)";
  for (const json of [
    `[{"branch":"feat/name","path":"${path}"}]`,
    `{"schema":2,"items":[{"branch":"feat/name","worktree":{"path":"${path}"}}]}`,
  ]) {
    setList(json);
    expect(await run("wts", "feat/name")).toEqual({ status: 0, output: `attach ${path}` });
  }
});

it("wts reports an unreadable list instead of a missing worktree", async () => {
  const { run, ok, list, wt, herdr } = await fixture();
  for (const bad of [
    "",
    "[",
    '[{"branch":"feat","path":"/repo.feat"}][{"branch":"feat","path":"/other"}]',
    '{"schema":1,"items":[{"branch":"feat","worktree":{"path":"/repo.feat"}}]}',
    '{"schema":3,"items":[]}',
    '{"items":[{"branch":"feat","worktree":{"path":"/p"}}]}',
    '"feat"',
    "null",
    '{"schema":2,"items":{}}',
    '["feat"]',
    "[{}]",
    '[{"path":"/repo.feat"}]',
    '{"schema":2,"items":[{}]}',
    '{"schema":2,"items":[{"worktree":{"path":"/repo.feat"}}]}',
    '[{"branch":"feat","path":1}]',
    '[{"branch":1,"path":"/p"}]',
    '{"schema":2,"items":[{"branch":"feat","worktree":{"path":1}}]}',
    '{"schema":2,"items":[{"branch":"feat","worktree":{"path":false}}]}',
    '{"schema":2,"items":[{"branch":"feat","worktree":{}}]}',
    '{"schema":2,"items":[{"branch":"feat","worktree":{"path":null}}]}',
    '{"schema":2,"items":[{"branch":"feat","worktree":{"path":""}}]}',
    '[{"branch":"feat","path":""}]',
    '{"schema":2,"items":[{"branch":"feat","worktree":false}]}',
  ]) {
    writeFileSync(wt, "");
    writeFileSync(herdr, "");
    writeFileSync(list, bad);
    const { status, output } = await run("wts", "feat");
    expect(status, bad).not.toBe(0);
    expect(output, bad).not.toContain("Worktree not found");
    expect(output, bad).not.toContain("attach ");
    expect(output, bad).toContain("Could not read worktrunk's list");
    expect(output, bad).not.toContain("Cannot index array");
    expect(await ok("grep", "-q", "^remove", wt), bad).toBe(false);
    expect(await ok("grep", "-q", "attach", herdr), bad).toBe(false);
  }
});

it("wts does not trust list output when worktrunk exits nonzero", async () => {
  const { run, ok, setList, herdr } = await fixture();
  setList('{"schema":2,"items":[{"branch":"feat","worktree":{"path":"/repo.feat"}}]}', 1);
  const { status, output } = await run("wts", "feat");
  expect(status).not.toBe(0);
  expect(output).toContain("worktrunk list failed");
  expect(output).not.toContain("Worktree not found");
  expect(output).not.toContain("attach ");
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
});

it("wts picker reads both list schemas and skips null and branch-only rows", async () => {
  const { run, setList, env, herdr, input } = await fixture();
  for (const json of [
    '[{"branch":"main","path":"/repo"},{"branch":"my feat","path":"/repo/my feat"},{"branch":null,"path":"/det"},{"branch":"only"}]',
    '{"schema":2,"items":[{"branch":"main","worktree":{"path":"/repo"}},{"branch":"my feat","worktree":{"path":"/repo/my feat"}},{"branch":null,"worktree":{"path":"/det"}},{"branch":"only","worktree":null}]}',
  ]) {
    setList(json);
    writeFileSync(herdr, "");
    env.FZF_SELECT = "my feat";
    expect(await run("wts")).toEqual({ status: 0, output: "attach /repo/my feat" });
    expect(readFileSync(input, "utf8").replaceAll("\0", "").replace(/\n+$/, "")).toBe("main\nmy feat");
  }
});

it("wts does not attach when fzf selects nothing", async () => {
  const { run, ok, herdr } = await fixture();
  expect(await run("wts")).toEqual({ status: 1, output: "No worktree selected" });
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
});

it("wts does not attach when fzf fails even if it prints a branch", async () => {
  const { run, env, herdr } = await fixture();
  env.FZF_SELECT = "feat";
  env.FZF_STATUS = "2";
  expect((await run("wts")).status).not.toBe(0);
  expect(statSync(herdr, { throwIfNoEntry: false })?.size ?? 0).toBe(0);
});

it("wts returns nonzero when attach fails", async () => {
  const { run, env } = await fixture();
  env.ATTACH_STATUS = "1";
  expect(await run("wts", "feat")).toEqual({ status: 1, output: "attach /repo.feat" });
});

it("wtc opens the schema 1 worktree after switch and skips attach when switch or the list fails", async () => {
  const { run, ok, env, setList, wt, herdr } = await fixture();
  expect(await run("wtc", "feat")).toEqual({ status: 0, output: "attach /repo.feat" });
  expect(await ok("grep", "-qx", "switch feat", wt)).toBe(true);
  writeFileSync(wt, "");
  writeFileSync(herdr, "");
  env.WT_SWITCH_STATUS = "1";
  const failed = await run("wtc", "feat");
  expect(failed.status).not.toBe(0);
  expect(failed.output).not.toContain("attach ");
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
  writeFileSync(herdr, "");
  env.WT_SWITCH_STATUS = "0";
  setList("{");
  const bad = await run("wtc", "feat");
  expect(bad.status).not.toBe(0);
  expect(bad.output).toContain("Could not read worktrunk's list");
  expect(bad.output).not.toContain("attach ");
});

it("wtc says the branch has no worktree when the list is valid and does not attach", async () => {
  const { run, ok, setList, wt, herdr } = await fixture();
  setList('[{"branch":"main","path":"/repo"}]');
  expect(await run("wtc", "feat")).toEqual({ status: 1, output: "Worktree not found: feat" });
  expect(await ok("grep", "-qx", "switch feat", wt)).toBe(true);
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
  writeFileSync(wt, "");
  writeFileSync(herdr, "");
  setList('{"schema":2,"items":[{"branch":"main","worktree":{"path":"/repo"}},{"branch":"feat"}]}');
  expect(await run("wtc", "feat")).toEqual({ status: 1, output: "Worktree not found: feat" });
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
});

it("wtc on the branch this checkout holds moves it to main and opens the worktree wt makes", async () => {
  const { run, ok, setList, env, git, wt } = await fixture();
  env.GIT_BRANCH = "feat/x";
  setList('[{"branch":"main","path":"/work/repo/main"},{"branch":"feat/x","path":"/work/repo/feat-x"}]');
  const { status, output } = await run("wtc");
  expect(status).toBe(0);
  expect(output.split("\n").at(-1)).toBe("attach /work/repo/feat-x");
  expect(await ok("grep", "-qx", "switch main", git)).toBe(true);
  expect(await ok("grep", "-qx", "switch feat/x", wt)).toBe(true);
  expect(await ok("grep", "-q", "^worktree", git)).toBe(false);
});

it("wtc on the branch this checkout holds stops when the checkout cannot leave it", async () => {
  const { run, ok, env, wt, herdr } = await fixture();
  env.GIT_BRANCH = "feat";
  env.GIT_SWITCH_STATUS = "1";
  const { status, output } = await run("wtc", "feat");
  expect(status).not.toBe(0);
  expect(output).toContain("Cannot switch to 'main'");
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
  expect(await ok("grep", "-q", "^switch", wt)).toBe(false);
});

it("wtc on the default branch this checkout holds leaves it there and opens nothing", async () => {
  const { run, ok, env, git, wt, herdr } = await fixture();
  env.GIT_BRANCH = "main";
  const { status, output } = await run("wtc");
  expect(status).not.toBe(0);
  expect(output).toContain("'main' is the default branch; it stays in this checkout");
  expect(await ok("grep", "-q", "^switch", git)).toBe(false);
  expect(await ok("grep", "-q", "^switch", wt)).toBe(false);
  expect(await ok("grep", "-q", "attach", herdr)).toBe(false);
});

it("wtc returns the attach failure", async () => {
  const { run, env } = await fixture();
  env.ATTACH_STATUS = "1";
  expect(await run("wtc", "feat")).toEqual({ status: 1, output: "attach /repo.feat" });
});

it("wtd removes a schema 1 worktree and closes its space", async () => {
  const { run, ok, wt, herdr } = await fixture();
  expect((await run("wtd", "feat")).status).toBe(0);
  expect(await ok("grep", "-qx", "remove feat --force", wt)).toBe(true);
  expect(await ok("grep", "-qx", "close repo.feat /repo.feat", herdr)).toBe(true);
});

it("wtd does not remove or close when the branch is missing or the list is unreadable", async () => {
  const { run, ok, setList, wt, herdr } = await fixture();
  expect(await run("wtd", "gone")).toEqual({ status: 1, output: "Worktree not found: gone" });
  expect(await ok("grep", "-q", "^remove", wt)).toBe(false);
  expect(await ok("grep", "-q", "^close", herdr)).toBe(false);
  writeFileSync(wt, "");
  writeFileSync(herdr, "");
  for (const bad of ["{", "[{}]", '{"schema":2,"items":[{"worktree":{"path":"/repo.feat"}}]}']) {
    setList(bad);
    const { status, output } = await run("wtd", "feat");
    expect(status).not.toBe(0);
    expect(output).toContain("Could not read worktrunk's list");
    expect(output).not.toContain("Worktree not found");
    expect(await ok("grep", "-q", "^remove", wt)).toBe(false);
    expect(await ok("grep", "-q", "^close", herdr)).toBe(false);
  }
});

it("wtd does not remove or close when worktrunk list exits nonzero", async () => {
  const { run, ok, setList, wt, herdr } = await fixture();
  setList('{"schema":2,"items":[{"branch":"feat","worktree":{"path":"/repo.feat"}}]}', 1);
  const { status, output } = await run("wtd", "feat");
  expect(status).not.toBe(0);
  expect(output).toContain("worktrunk list failed");
  expect(output).not.toContain("Worktree not found");
  expect(await ok("grep", "-q", "^remove", wt)).toBe(false);
  expect(await ok("grep", "-q", "^close", herdr)).toBe(false);
});

it("wtd does not close the space when remove fails", async () => {
  const { run, ok, env, setList, wt, herdr } = await fixture();
  setList('{"schema":2,"items":[{"branch":"feat","worktree":{"path":"/repo.feat"}}]}');
  env.WT_REMOVE_STATUS = "1";
  expect((await run("wtd", "feat")).status).not.toBe(0);
  expect(await ok("grep", "-qx", "remove feat --force", wt)).toBe(true);
  expect(await ok("grep", "-q", "^close", herdr)).toBe(false);
});

it("the shell block leaves a person's t and d alone and defines none of its own", async () => {
  const { run, root, localOut } = await fixture();
  await localOut("child");
  const result = await run(
    "bash",
    "-c",
    `alias t="echo my t"; d() { echo my d; }
    source "$1"; alias t; d; alias d 2>/dev/null; alias dev`,
    "_",
    `${root}/config/shell/bercail.inc.sh`,
  );
  expect(result).toEqual({ status: 0, output: "alias t='echo my t'\nmy d\nalias dev='worktree-dev'" });
});
