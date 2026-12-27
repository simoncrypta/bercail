// A Graphite desk on origin/master, one commit ahead of local master.
import { expect, it, type TestContext } from "vite-plus/test";
import { isolate } from "./shell.ts";

const config = (backend: string) =>
  `printf '[git]\\n"%s" = "${backend}"\\n' "$MAIN" >"$XDG_CONFIG_HOME/bercail/config.toml"`;
const policy = `printf 'push = "main"\\nintegrate = "pr"\\n' >"$WT/.bercail/policy.toml"
git -C "$WT" add -f .bercail/policy.toml`;

function setup(ctx: TestContext) {
  const { dir, env, run, stub, need, needCompiled } = isolate();
  need(ctx, "git", "jq", "flock");
  needCompiled(ctx);
  // land_setup serves GitHub from its local bare repo through its own ssh.
  Object.assign(env, { BATS_TEST_TMPDIR: dir, BATS_TEST_DIRNAME: `${env.ROOT}/tests`, GIT_ALLOW_PROTOCOL: "file:ssh" });
  stub(
    "gt",
    `echo "gt $*" >>"$LOG"
    if [ -f "$STATE/gt-rc" ]; then echo 'cannot track branch' >&2; exit "$(cat "$STATE/gt-rc")"; fi`,
  );
  const sh = (script: string, code = 0) => {
    const prelude = `source "$ROOT/tests/test_helper.bash"; source "$ROOT/tests/land_card.bash"`;
    const { status, output } = run(["bash", "-eo", "pipefail", "-c", `${prelude}; ${script}`]);
    expect(status, output).toBe(code);
    return output.replace(/\n$/, "");
  };
  sh(`TEST_REAL_HOME=$HOME TEST_REAL_PATH=$PATH
    land_setup
    git clone -q "$ORIGIN" other; git -C other commit -q --allow-empty -m upstream; git -C other push -q origin master
    git -C "$MAIN" fetch -q; git -C "$WT" merge -q --ff-only origin/master
    ${policy}
    described "$WT" 'file: add a line'
    mkdir -p "$XDG_CONFIG_HOME/bercail"
    ${config("gt")}
    echo '{"trunk":"master"}' >"$MAIN/.git/.graphite_repo_config"
    declare -p BERCAIL_ROLE BERCAIL_LAND_POLL BERCAIL_LAND_TIMEOUT FAKE STATE LOG HERDR_APP_BIN HC_BIN BERCAIL_HERDR_LAYOUT MAIN WT BERCAIL >desk`);
  const desk = (script: string, code = 0) => sh(`source ./desk; ${script}`, code);
  const git = (args: string) => desk(`git -C "$WT" ${args}`);
  const heads = () => git("for-each-ref --format='%(refname:short) %(objectname)' refs/heads/");
  const branch = () => git("branch --show-current");
  const tree = () => git("write-tree");
  const tracks = () => desk(`awk '/^gt /' "$LOG"`);
  const waits = (...shas: string[]) => {
    const starts = desk('cat "$STATE/starts"').split("\n");
    expect(starts).toEqual(shas.map((sha, i) => expect.stringContaining(`--wait ${sha} --branch pr${i + 1} `)));
  };
  const wt = desk('echo "$WT"');
  const track = `gt --cwd ${wt} track pr1 --parent master --no-interactive`;
  const land = (name = "pr1", code = 0) => desk(`"$BERCAIL" land "$WT" --new-branch ${name}`, code);
  const refused = (why: string, { argv = "", formatted = false, args = "pr1" } = {}) => {
    const before = [heads(), branch()];
    const staged = tree();
    const output = land(args, 1);
    expect(output.split("bercail land: ").slice(1).join("\n")).toContain(why);
    expect([heads(), branch()]).toEqual(before);
    if (formatted) expect(git("show :file.txt")).toBe("formatted");
    else expect(tree()).toBe(staged);
    expect(tracks()).toBe(argv);
    desk('[ ! -s "$STATE/starts" ]');
    return output;
  };
  return { sh: desk, git, heads, branch, tree, tracks, track, waits, land, refused, wt };
}

it("tracks on stale local master without moving the reviewed base or either branch", (ctx) => {
  const { git, tree, land, branch, heads, tracks, track, waits, wt } = setup(ctx);
  const base = git("rev-parse origin/master");
  const local = git("rev-parse master");
  const staged = tree();
  const output = land();
  const sha = git("rev-parse HEAD");
  expect(git("log -1 --format='%T %P'")).toBe(`${staged} ${base}`);
  expect(branch()).toBe("pr1");
  expect(heads()).toBe(`login ${base}\nmaster ${local}\npr1 ${sha}`);
  expect(tracks()).toBe(track);
  waits(sha);
  expect(output).toContain(
    `committed ${sha.slice(0, 12)} on new branch pr1, tracked in Graphite on master: file: add a line`,
  );
  expect(output).toContain(`next: gt submit --no-stack --no-interactive --cwd ${wt}, so its PR opens and its CI runs`);
  expect(output).toMatch(/the local master is behind origin\/master.*fast-forward it first/s);
});

it("stacks a second PR on the first PR, not master", (ctx) => {
  const { sh, land, git, tree, branch, tracks, track, waits, wt } = setup(ctx);
  sh(`echo '{"trunks":[{"name":"master"}]}' >"$MAIN/.git/.graphite_repo_config"`);
  land();
  const first = git("rev-parse HEAD");
  sh(`echo second >>"$WT/file.txt"; git -C "$WT" add file.txt; described "$WT" 'file: second line'`);
  const staged = tree();
  land("pr2");
  expect(git("log -1 --format='%T %P'")).toBe(`${staged} ${first}`);
  expect(branch()).toBe("pr2");
  expect(git("rev-parse pr1")).toBe(first);
  expect(tracks()).toBe(`${track}\ngt --cwd ${wt} track pr2 --parent pr1 --no-interactive`);
  waits(first, git("rev-parse HEAD"));
});

it("after a waiter failure starts only the wait, without a second commit or track", (ctx) => {
  const { sh, land, heads, git, tracks, track, waits } = setup(ctx);
  sh('touch "$STATE/run-fails"');
  expect(land("pr1", 1)).toContain("on pr1, but hc could not start");
  const before = heads();
  const sha = git("rev-parse HEAD");
  sh('rm -f "$STATE/run-fails"');
  const output = land();
  expect(output).toContain("HEAD is already the described tree; no new commit");
  expect(output).toContain("the local master is behind origin/master");
  expect(heads()).toBe(before);
  expect(tracks()).toBe(track);
  waits(sha);
});

const hook = (name: string, body = "exit 1") =>
  `printf '#!/bin/sh\\n%s\\n' '${body}' >"$MAIN/.git/hooks/${name}"; chmod +x "$MAIN/.git/hooks/${name}"`;

it("undoes a formatter's commit and leaves its output staged on the desk", (ctx) => {
  const { sh, refused } = setup(ctx);
  sh(hook("pre-commit", "printf formatted >file.txt && git add file.txt"));
  refused("a hook changed it", { formatted: true });
});

it("shows gt's error and undoes the commit if tracking fails", (ctx) => {
  const { sh, refused, track } = setup(ctx);
  sh('echo 1 >"$STATE/gt-rc"');
  expect(refused("gt track failed", { argv: track })).toMatch(/cannot track branch.*land undid the commit/s);
});

it("refuses a CI branch other than the PR branch gt submit publishes", (ctx) => {
  const { refused, branch } = setup(ctx);
  const output = refused("--ci-branch other", { args: "pr1 --ci-branch other" });
  expect(output).toMatch(/--ci-branch other.*nothing was committed/s);
  expect(branch()).toBe("login");
});

it("refuses a merge in progress and preserves both parents", (ctx) => {
  const { sh, git, refused } = setup(ctx);
  sh(`git -C "$MAIN" commit -q --allow-empty -m divergent
    git -C "$WT" restore --staged --worktree .; git -C "$WT" merge -q --no-commit --no-ff master
    ${policy}
    described "$WT" 'login: merge master'`);
  refused("merge under way");
  expect(git("rev-parse MERGE_HEAD")).toBe(sh('git -C "$MAIN" rev-parse HEAD'));
});

it.for([
  ["a rejected commit even with a same-name tag", `git -C "$WT" tag login; ${hook("pre-commit")}`, "git commit failed"],
  ["a rejected post-checkout hook", hook("post-checkout"), "git switch failed"],
  ["a divergent local master", 'git -C "$MAIN" commit -q --allow-empty -m divergent', "not under HEAD"],
  ["a missing remote trunk", 'git -C "$WT" update-ref -d refs/remotes/origin/master', "cannot read origin/master"],
  ["a gt override without a trunk", 'rm -f "$MAIN/.git/.graphite_repo_config"', ".graphite_repo_config"],
  ["a second commit on pr1", 'git -C "$WT" switch -qc pr1', "pr1 exists; land --new-branch commits only once"],
  ["another existing branch", 'git -C "$WT" branch pr1 master', "pr1 exists"],
  ["the gh backend", config("gh"), "git backend gt"],
  [
    "direct integration",
    `git -C "$WT" restore --staged --worktree .bercail/policy.toml; described "$WT" 'file: add a line'`,
    'integrate = "direct"',
  ],
  ["an empty index diff", 'git -C "$WT" commit -qm "existing change"', "nothing is staged"],
] as const)("land --new-branch refuses %s", ([, arrange, why], ctx) => {
  const { sh, refused } = setup(ctx);
  sh(arrange);
  refused(why);
});
