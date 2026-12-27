// review-pr stack discovery (src/reviewStack.ts): the gh or Origin stack view linked
// from trunk, and the GitHub walk, as root-first PR numbers.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { nativeOrder } from "../src/reviewStack.ts";
import { isolate } from "./shell.ts";

const member = (branch: unknown, parent: unknown, number: unknown) => ({ branch, parent, number });

// As discovery reads it: stdout only on success.
const order = (ctx: TestContext, payload: string) => {
  const { run, dir, needCompiled } = isolate();
  needCompiled(ctx);
  const script = `source "$ROOT/lib/common.sh"
    rc=0; out="$(run_compiled review-pr native-order <<<"$1" 2>err)" || rc=$?
    printf '%s' "$out"; exit "$rc"`;
  const { status, output } = run(["bash", "-c", script, "order", payload]);
  return { status, output, error: readFileSync(join(dir, "err"), "utf8") };
};

const cases: ReadonlyArray<[string, unknown, { status: number; output: string; error: string }]> = [
  [
    "a shuffled stack, with and without refs/heads/",
    {
      trunk: "refs/heads/main",
      members: [member("b", "refs/heads/a", 2), member("refs/heads/a", "main", 1), member("c", "b", "3")],
    },
    { status: 0, output: "1\n2\n3", error: "" },
  ],
  [
    "a fork",
    { trunk: "main", members: [member("a", "main", 1), member("b", "main", 2)] },
    { status: 2, output: "", error: "" },
  ],
  [
    "a cycle off trunk",
    { trunk: "main", members: [member("a", "b", 1), member("b", "a", 2)] },
    { status: 1, output: "", error: "disconnected or cyclic native stack\n" },
  ],
  [
    "a cycle through trunk",
    { trunk: "main", members: [member("a", "main", 1), member("main", "a", 2)] },
    { status: 1, output: "", error: "cycle in stack at main\n" },
  ],
  [
    "two branches with the same numeric PR",
    { trunk: "main", members: [member("a", "main", 1), member("b", "a", 1)] },
    { status: 1, output: "", error: "cycle in stack at 1\n" },
  ],
  [
    "one PR on two branches",
    { trunk: "main", members: [member("a", "main", 1), member("b", "a", "1")] },
    { status: 1, output: "", error: "cycle in stack at 1\n" },
  ],
  [
    "a branch with no PR",
    { trunk: "main", members: [member("a", "main", null)] },
    { status: 1, output: "", error: "stack branch a has no PR\n" },
  ],
  [
    "a parent that is not a branch name",
    { trunk: "main", members: [member("a", "main", 1), member("b", null, 2)] },
    { status: 1, output: "", error: "" },
  ],
];
for (const [name, payload, want] of cases) {
  it(`native order: ${name}`, (ctx) => {
    expect(order(ctx, JSON.stringify(payload))).toEqual(want);
  });
}

// Bash read each name and number through "$(jq -r ...)", which drops NUL bytes and
// trailing newlines, and refused a trunk named null.
it("native order compares names as Bash kept them", () => {
  const view = (trunk: string, ...members: Array<unknown>) => nativeOrder(JSON.stringify({ trunk, members }));
  expect(view("main\n", member("x\u0000y\n", "main\n", "3\n"), member("z", "xy", 4))).toEqual({
    code: 1,
    error: "disconnected or cyclic native stack",
  });
  expect(view("main", member("x\u0000y\n", "main", "3\n"), member("z", "xy", 4))).toEqual({
    code: 0,
    numbers: ["3", "4"],
  });
  expect(view("null", member("a", "null", 1))).toEqual({ code: 1 });
  // One refs/heads/ comes off, as jq's sub took one.
  expect(view("main", member("refs/heads/refs/heads/a", "main", 1), member("b", "refs/heads/a", 2))).toEqual({
    code: 1,
    error: "disconnected or cyclic native stack",
  });
  expect(view("main", member("", "main", 1))).toEqual({
    code: 1,
    error: "native stack has a branch with no name",
  });
  expect(nativeOrder('{"trunk":"main","members":{"a":{"branch":"a","parent":"main","number":1}}}')).toEqual({
    code: 1,
  });
});

it("native order takes a PR number only as plain digits, not as JavaScript reads it", (ctx) => {
  const view = (number: string) => `{"trunk":"main","members":[{"branch":"a","parent":"main","number":${number}}]}`;
  expect(order(ctx, view("100000000000000000001"))).toEqual({ status: 0, output: "100000000000000000001", error: "" });
  for (const number of ["5.0", "1E+2"]) {
    expect(order(ctx, view(number))).toEqual({ status: 1, output: "", error: "stack branch a has no PR\n" });
  }
  expect(order(ctx, "not json").status).toBe(1);
});

type Pr = { number: number; baseRefName: string; headRefName: string; isCrossRepository?: boolean };
const pr = (number: number, baseRefName: string, headRefName: string, isCrossRepository = false): Pr => ({
  number,
  baseRefName,
  headRefName,
  isCrossRepository,
});

// The GitHub walk against a fake gh that answers pr list and pr view from PRS.
const walk = (ctx: TestContext, prs: Array<Pr>, entry: Pr, gh = "") => {
  const { run, dir, stub, need, needCompiled } = isolate();
  need(ctx, "jq");
  needCompiled(ctx);
  writeFileSync(join(dir, "prs.json"), JSON.stringify(prs));
  writeFileSync(join(dir, "entry.json"), JSON.stringify(entry));
  stub(
    "gh",
    `printf '%s\\n' "$*" >>"$GH_DIR/calls"
    ${gh}
    case "$1 $2" in
      "pr list") field=headRefName; [ "$3" = --base ] && field=baseRefName
        jq -c --arg f "$field" --arg v "$4" '[.[] | select(.[$f] == $v)]' "$GH_DIR/prs.json" ;;
      "pr view") jq -c --argjson n "$3" '.[] | select(.number == $n)' "$GH_DIR/prs.json" ;;
    esac`,
  );
  const script = `source "$ROOT/lib/common.sh"
    rc=0; out="$(run_compiled review-pr github-stack -- github.com/acme/w "$1" main 30 2>err)" || rc=$?
    printf '%s' "$out"; exit "$rc"`;
  const { status, output } = run(["bash", "-c", script, "walk", join(dir, "entry.json")], { env: { GH_DIR: dir } });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trimEnd().split("\n") : [];
  return { status, output, error: readFileSync(join(dir, "err"), "utf8"), calls };
};
const json = "number,baseRefName,headRefName,isCrossRepository,url";

it("the GitHub walk goes down to trunk, then up from the root, skipping a fork's same-named head", (ctx) => {
  const stack = [pr(1, "main", "a"), pr(2, "a", "b"), pr(3, "b", "c"), pr(9, "x", "a", true)];
  expect(walk(ctx, stack, stack[1]!)).toEqual({
    status: 0,
    output: "1\n2\n3",
    error: "",
    calls: [
      `pr list --head a --state open --limit 50 -R github.com/acme/w --json ${json}`,
      "pr view 1 -R github.com/acme/w --json number,baseRefName,headRefName,isCrossRepository",
      `pr list --base a --state open --limit 50 -R github.com/acme/w --json ${json}`,
      `pr list --base b --state open --limit 50 -R github.com/acme/w --json ${json}`,
      `pr list --base c --state open --limit 50 -R github.com/acme/w --json ${json}`,
    ],
  });
});

it("the GitHub walk stops at a cross-repo child and reviews a fork alone (2)", (ctx) => {
  const cross = [pr(1, "main", "a"), pr(2, "a", "b", true), pr(3, "b", "c")];
  expect(walk(ctx, cross, cross[0]!)).toMatchObject({ status: 0, output: "1\n2" });
  const fork = [pr(1, "main", "a"), pr(2, "a", "b"), pr(3, "a", "c")];
  expect(walk(ctx, fork, fork[0]!)).toMatchObject({ status: 2, output: "", error: "" });
  // A cross-repo root lists nothing based on its head.
  const root = [pr(1, "main", "a", true), pr(2, "a", "b")];
  expect(walk(ctx, root, root[0]!)).toEqual({ status: 0, output: "1", error: "", calls: [] });
});

it("the GitHub walk passes gh's own error through and gives up on the stack (1)", (ctx) => {
  const stack = [pr(1, "main", "a"), pr(2, "a", "b")];
  expect(walk(ctx, stack, stack[1]!, 'echo "gh: HTTP 502" >&2; exit 1')).toMatchObject({
    status: 1,
    output: "",
    error: "gh: HTTP 502\n",
  });
});

it("the GitHub walk refuses 50 children, a cycle, and gh output it cannot read", (ctx) => {
  const wide = [pr(1, "main", "a"), ...Array.from({ length: 50 }, (_, i) => pr(10 + i, "a", `k${i}`))];
  expect(walk(ctx, wide, wide[0]!)).toMatchObject({
    status: 1,
    error: "branched or truncated stack: 50 open PRs are based on a; refusing to guess\n",
  });
  const loop = [pr(1, "main", "a"), pr(2, "a", "b"), pr(3, "b", "a")];
  expect(walk(ctx, loop, loop[0]!)).toMatchObject({ status: 1, error: "cycle in stack at 2\n" });
  // Bash read this as no PRs and reviewed a partial stack.
  expect(walk(ctx, loop, loop[0]!, 'echo "not json"; exit 0')).toMatchObject({
    status: 1,
    error: "gh pr list printed no JSON list; refusing to guess\n",
  });
});

// gh stack discovery in a private clone, against a fake gh: a remote with
// branches one and two, and a source clone of it.
const ghStackRun = (ctx: TestContext, gh: string, catalog?: string, sync = "sync", before = "") => {
  const { run, dir, stub, need, needCompiled } = isolate();
  need(ctx, "git");
  needCompiled(ctx);
  stub("gh", `printf '%s %s\\n' "$PWD" "$*" >>"$GH_DIR/calls"\n${gh}`);
  const setup = run([
    "bash",
    "-ec",
    `git init -q --bare -b main remote.git; git init -q -b main seed; cd seed
    git config user.email t@e; git config user.name t
    echo base >f; git add f; git commit -qm base
    git switch -qc one; echo one >>f; git commit -qam one
    git switch -qc two; echo two >>f; git commit -qam two
    git push -q ../remote.git main one two; cd ..; git clone -q remote.git src
    printf '{"number":2,"headRefName":"two","headRefOid":"%s","url":"https://github.com/acme/w/pull/2"}' \\
      "$(git -C seed rev-parse two)" >entry.json`,
  ]);
  expect(setup.status, setup.output).toBe(0);
  if (catalog) writeFileSync(join(dir, "src/.git/gh-stack"), catalog);
  if (before) expect(run(["bash", "-ec", before]).status).toBe(0);
  const script = `source "$ROOT/lib/common.sh"
    rc=0; out="$(run_compiled review-pr gh-stack -- src entry.json "$1" github.com/acme/w 30 30 2>err)" || rc=$?
    printf '%s' "$out"; exit "$rc"`;
  const { status, output } = run(["bash", "-c", script, "gh-stack", sync], { env: { GH_DIR: dir } });
  const git = (repo: string, ...args: Array<string>) => run(["git", "-C", join(dir, repo), ...args]).output.trim();
  return {
    status,
    output,
    error: readFileSync(join(dir, "err"), "utf8"),
    git,
    calls: existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "",
  };
};
const catalog = JSON.stringify({
  stacks: [
    {
      branches: [
        { branch: "one", pullRequest: { number: 1 } },
        { branch: "two", pullRequest: { number: 2 } },
      ],
    },
  ],
});

it("gh stack: the source catalog's stack is synced only in the private clone", (ctx) => {
  const view = `'{"trunk":"main","branches":[{"name":"one","pr":{"number":1.0}},{"name":"two","pr":{"number":2}}]}'`;
  const { status, output, error, git, calls } = ghStackRun(
    ctx,
    `case "$1 $2" in "api --hostname") echo '[]' ;; "stack view") echo ${view} ;; *) exit 9 ;; esac`,
    catalog,
  );
  // The number keeps its text, as jq passed it on, so the native order still refuses 1.0.
  expect({ status, output, error }).toEqual({
    status: 0,
    output:
      '{"trunk":"main","members":[{"branch":"one","parent":"main","number":1.0},{"branch":"two","parent":"one","number":2}]}',
    error: "",
  });
  expect(git("sync", "symbolic-ref", "HEAD")).toBe("refs/heads/two");
  expect(git("sync", "rev-parse", "HEAD")).toBe(git("seed", "rev-parse", "two"));
  // The catalog's other branch moves to origin's tip there too.
  expect(git("sync", "rev-parse", "refs/heads/one")).toBe(git("seed", "rev-parse", "one"));
  expect(git("src", "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(calls).toMatch(/\/sync stack view --json\n$/);
});

it("gh stack: no stack for the PR is 3, a 404 included; another gh error is 1 and says so", (ctx) => {
  expect(ghStackRun(ctx, `echo '[]'`)).toMatchObject({ status: 3, output: "", error: "" });
  expect(ghStackRun(ctx, `echo 'gh: Not Found (HTTP 404)' >&2; exit 1`)).toMatchObject({ status: 3, error: "" });
  expect(ghStackRun(ctx, `echo 'gh: Unauthorized (HTTP 401)' >&2; exit 1`, catalog)).toMatchObject({
    status: 1,
    output: "",
    error: "GitHub stack discovery failed: gh: Unauthorized (HTTP 401)\n",
  });
});

it("gh stack: a remote stack is checked out by gh in the private clone, without its old catalog", (ctx) => {
  const { status, error, calls } = ghStackRun(
    ctx,
    `case "$1 $2" in
      "api --hostname") echo '[{}]' ;;
      "stack checkout") [ ! -e .git/gh-stack ] || exit 7; echo moved; echo note >&2 ;;
      "stack view") echo '{"trunk":"main","branches":[{"name":"two","pr":{"number":2}}]}' ;;
      *) exit 9 ;;
    esac`,
    catalog,
    "sync",
    `git clone -q src sync; echo '{"stacks":[]}' >sync/.git/gh-stack`,
  );
  expect({ status, error }).toEqual({ status: 0, error: "moved\nnote\n" });
  expect(calls).toMatch(/\/sync stack checkout https:\/\/github.com\/acme\/w\/pull\/2\n/);
});

it("gh stack: a private clone that is the source itself is refused", (ctx) => {
  const { status, output, git } = ghStackRun(ctx, `echo '[]'`, catalog, "src");
  expect({ status, output }).toEqual({ status: 1, output: "" });
  expect(git("src", "symbolic-ref", "HEAD")).toBe("refs/heads/main");
});

// Each step that fails stops discovery: 1 with its reason, or jq's 5 for a view
// that is not a stack.
const okGh = (view = `echo '{"trunk":"main","branches":[]}'`, checkout = "exit 0") =>
  `case "$1 $2" in "api --hostname") echo "$GH_API" ;; "stack checkout") ${checkout} ;; "stack view") ${view} ;; *) exit 9 ;; esac`;
for (const [name, gh, cat, want, before] of [
  [
    "two catalog stacks",
    okGh(),
    JSON.stringify({
      stacks: [{ branches: [{ branch: "two" }] }, { branches: [{ branch: "x", pullRequest: { number: 2 } }] }],
    }),
    { status: 1, error: "jq: error: ambiguous stack membership\n" },
  ],
  [
    "a catalog it cannot read",
    okGh(),
    catalog,
    { status: 1, error: expect.stringContaining("jq: error: Could not open") },
    "chmod 000 src/.git/gh-stack",
  ],
  [
    "a head it cannot check out",
    okGh(),
    catalog,
    { status: 1, error: "fatal: unable to read tree (0000000000000000000000000000000000000000)\n" },
    'printf \'{"number":2,"headRefName":"two","headRefOid":"%040d"}\' 0 >entry.json',
  ],
  [
    "a failed stack checkout",
    `GH_API='[{}]'; ${okGh(undefined, "echo nope >&2; exit 4")}`,
    catalog,
    { status: 1, error: "nope\n" },
  ],
  ["a failed stack view", okGh("echo gone >&2; exit 1"), catalog, { status: 1, error: "gone\n" }],
  [
    "a view that is not a stack",
    okGh("echo '[1]'"),
    catalog,
    { status: 5, error: "jq: error: gh stack view is not a stack\n" },
  ],
] as const) {
  it(`gh stack: ${name} stops discovery`, (ctx) => {
    const got = ghStackRun(ctx, `GH_API='[]'\n${gh}`, cat, "sync", before ?? "");
    expect({ status: got.status, error: got.error }).toEqual(want);
    expect(got.output).toBe("");
  });
}

it("gh stack: a blank catalog is a stack with no branches, as jq read it", (ctx) => {
  const gh = `case "$1 $2" in "api --hostname") echo '[]' ;; "stack view") echo '{"trunk":"main","branches":[]}' ;; esac`;
  const { status, output, error, git } = ghStackRun(ctx, gh, "\n");
  expect({ status, output, error }).toEqual({ status: 0, output: '{"trunk":"main","members":[]}', error: "" });
  expect(git("sync", "symbolic-ref", "HEAD")).toBe("refs/heads/two");
});

// Graphite discovery against a fake gt: a remote with g1, g2 and g3 on main,
// gt's log read from log-<checked-out branch> and its branch info from info-<branch>.
const chain = "◯ g3\n◉ g2\n◯ g1\n◯ main\n";
const infoOf = (name: string, pr: number, parent: string) => `${name}\n\nPR #${pr} x\n\nParent: ${parent}\nChildren:\n`;
const graphiteRun = (ctx: TestContext, files: Record<string, string>, entry = "g2", sync = "sync") => {
  const { run, dir, stub, need, needCompiled } = isolate();
  need(ctx, "git");
  needCompiled(ctx);
  stub(
    "gt",
    `printf '%s\\n' "$*" >>"$GT_DIR/calls"
    while [ "$1" != --cwd ]; do set -- "$@" "$1"; shift; done; cwd=$2
    case "$3 $4" in
      "get "*) [ -f "$GT_DIR/get-fail" ] && { echo out; echo err >&2; echo more; exit 1; }
        git -C "$cwd" fetch -q origin && for b in g1 g2 g3; do git -C "$cwd" update-ref refs/heads/$b origin/$b; done ;;
      "log short") [ -f "$GT_DIR/log-fail" ] && { echo "log broke" >&2; exit 3; }
        cat "$GT_DIR/log-$(git -C "$cwd" symbolic-ref --short HEAD)" ;;
      "branch info") [ -f "$GT_DIR/info-fail-$6" ] && { echo "no info for $6" >&2; exit 2; }
        cat "$GT_DIR/info-$6" ;;
    esac`,
  );
  const setup = run([
    "bash",
    "-ec",
    `git init -q --bare -b main remote.git; git init -q -b main seed; cd seed
    git config user.email t@e; git config user.name t; echo 0 >f; git add f; git commit -qm 0
    for b in g1 g2 g3; do git switch -qc $b; echo $b >>f; git commit -qam $b; done
    git push -q ../remote.git main g1 g2 g3; cd ..; git clone -q remote.git src`,
  ]);
  expect(setup.status, setup.output).toBe(0);
  const all = {
    "src/.git/.graphite_repo_config": '{"trunk":"main"}',
    "log-g1": chain,
    "log-g2": chain,
    "info-g1": infoOf("g1", 1, "main"),
    "info-g2": infoOf("g2", 2, "g1"),
    "info-g3": infoOf("g3", 3, "g2"),
    ...files,
  };
  for (const [name, body] of Object.entries(all)) writeFileSync(join(dir, name), body);
  const script = `source "$ROOT/lib/common.sh"
    rc=0; out="$(run_compiled review-pr graphite-stack -- src "$1" "$2" 2>err)" || rc=$?
    printf '%s' "$out"; exit "$rc"`;
  const { status, output } = run(["bash", "-c", script, "graphite", entry, sync], { env: { GT_DIR: dir } });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "";
  return { status, output, error: readFileSync(join(dir, "err"), "utf8"), calls };
};

it("graphite: a middle entry re-logs from the root, with gt only in the private clone", (ctx) => {
  const { status, output, error, calls } = graphiteRun(ctx, {});
  expect({ status, output, error }).toEqual({ status: 0, output: "1\n2\n3", error: "" });
  expect(calls).toContain("get g1 --remote-upstack --no-checkout --no-restack --no-interactive --cwd sync\n");
  expect(
    calls
      .trimEnd()
      .split("\n")
      .every((call) => call.endsWith(" --no-interactive --cwd sync")),
  ).toBe(true);
});

for (const [name, files, entry, sync, want] of [
  [
    "a fork in the root log is 2",
    { "log-g1": "◯ g3\n│ ◯ gx\n◯─┘ g1\n◯ main\n" },
    "g2",
    "sync",
    { status: 2, error: "branched stack in gt log short; refusing to pick a side\n" },
  ],
  [
    "a parent that disagrees with the log is 1",
    { "info-g3": infoOf("g3", 3, "g1") },
    "g2",
    "sync",
    { status: 1, error: "gt branch info parent of g3 is g1, but gt log short --stack says g2; refusing to guess\n" },
  ],
  [
    "a branch with no PR is 1",
    { "info-g2": "g2\n\nParent: g1\n" },
    "g2",
    "sync",
    { status: 1, error: "branch g2 has no PR in gt branch info\n" },
  ],
  [
    "a log that misses trunk is 1",
    { "log-g1": "◯ g2\n◯ g1\n◯ develop\n" },
    "g1",
    "sync",
    { status: 1, error: "gt log short --stack did not reach trunk main (ended at develop)\n" },
  ],
  [
    "a failed gt get shows its output in order",
    { "get-fail": "" },
    "g2",
    "sync",
    { status: 1, error: "gt get g2 failed in the private clone: out\nerr\nmore\n" },
  ],
  [
    "a repeated branch is 1",
    { "log-g1": "◯ g2\n◯ g1\n◯ g2\n◯ g1\n◯ main\n" },
    "g1",
    "sync",
    { status: 1, error: "cycle in stack at g2\n" },
  ],
  [
    "a branch outside the root stack is 1",
    { "log-g1": "◯ g3\n◯ g1\n◯ main\n" },
    "g2",
    "sync",
    { status: 1, error: "branch g2 is not in the root stack; refusing to guess\n" },
  ],
  [
    "a failed gt log is 1",
    { "log-fail": "" },
    "g2",
    "sync",
    { status: 1, error: "gt log short --stack failed: log broke\n" },
  ],
  [
    "a branch gt get did not bring is 1",
    {},
    "gz",
    "sync",
    {
      status: 1,
      error:
        "error: pathspec 'gz' did not match any file(s) known to git\nprivate clone has no branch gz after gt get\n",
    },
  ],
  [
    "a failed branch info is 1",
    { "info-fail-g3": "" },
    "g2",
    "sync",
    { status: 1, error: "gt branch info g3 failed: no info for g3\n" },
  ],
  [
    "trunk alone has no PRs",
    { "log-main": "◯ main\n" },
    "main",
    "sync",
    { status: 1, error: "gt log short --stack of main has no PRs above trunk\n" },
  ],
  [
    "a clone that is the source is refused",
    {},
    "g2",
    "src",
    { status: 1, error: "private Graphite clone shares a git dir with the source; refusing to sync\n" },
  ],
] as const) {
  it(`graphite: ${name}`, (ctx) => {
    const got = graphiteRun(ctx, files, entry, sync);
    expect({ status: got.status, output: got.output, error: got.error }).toEqual({ output: "", ...want });
  });
}

it("graphite: gt's colours and a zero-padded PR number read as bash read them", (ctx) => {
  const colour = "\u001b[36m◯\u001b[0m g3\n◉ g2\u001b[0m\n◯ g1\n◯ main\n";
  const files = { "log-g1": colour, "log-g2": colour, "info-g1": infoOf("g1", 1, "main").replace("PR #1", "PR #001") };
  expect(graphiteRun(ctx, files)).toMatchObject({ status: 0, output: "1\n2\n3", error: "" });
});

it("graphite: a trunk from the config's trunks list, and an annotated branch", (ctx) => {
  const trunks = { "src/.git/.graphite_repo_config": '{"trunks":[{"name":"develop"},{"name":"main"}]}' };
  const noted = "◯ g3\n◉ g2 (needs restack)\n◯ g1\n◯ main\n";
  expect(graphiteRun(ctx, { ...trunks, "log-g1": noted, "log-g2": noted })).toMatchObject({
    status: 0,
    output: "1\n2\n3",
  });
});

it("graphite: no gt on PATH is 1 and says so", (ctx) => {
  const { run, needCompiled } = isolate();
  needCompiled(ctx);
  // Only the tools run_compiled needs, and the test's own node: no gt can be there.
  const result = run([
    "bash",
    "-c",
    `. "$ROOT/tests/tool_path.sh" && tool_path "$PWD/tools" bash dirname
    PATH="$PWD/bin:$PWD/tools" exec bash -c 'source "$ROOT/lib/common.sh"; run_compiled review-pr graphite-stack -- src g2 sync'`,
  ]);
  expect(result).toEqual({ status: 1, output: "review-pr needs gt on PATH (this repo is Graphite-initialized)\n" });
});

// The gather's discovery, as lib/review.sh calls it, against fake gh and origin
// that answer from PRS (gh pr list and view, repo view) or ORIGIN (stack view).
type Discover = {
  prs: Array<Pr>;
  entry?: Pr;
  backend?: string;
  origin?: string;
  gh?: string;
  source?: string;
  head?: string;
};
const discover = (
  ctx: TestContext,
  { prs, entry = prs[0], backend = "gh", origin = "", gh = "", source = "", head = "" }: Discover,
) => {
  const { run, dir, stub, need, needCompiled } = isolate();
  need(ctx, "jq", "git");
  needCompiled(ctx);
  writeFileSync(join(dir, "prs.json"), JSON.stringify(prs));
  writeFileSync(join(dir, "entry.json"), JSON.stringify(entry));
  stub(
    "gh",
    `printf 'gh %s\\n' "$*" >>"$GH_DIR/calls"
    ${gh}
    case "$1 $2" in
      "repo view") echo '{"defaultBranchRef":{"name":"main"}}' ;;
      "pr list") field=headRefName; [ "$3" = --base ] && field=baseRefName
        jq -c --arg f "$field" --arg v "$4" '[.[] | select(.[$f] == $v)]' "$GH_DIR/prs.json" ;;
      "pr view") jq -c --argjson n "$3" '.[] | select(.number == $n)' "$GH_DIR/prs.json" ;;
      *) exit 9 ;;
    esac`,
  );
  stub("origin", `printf 'origin %s in %s\\n' "$*" "$(ls -A | wc -l)" >>"$GH_DIR/calls"\n${origin}`);
  if (source) expect(run(["git", "init", "-q", source]).status).toBe(0);
  if (head) expect(run(["git", "-C", source, "symbolic-ref", "refs/remotes/origin/HEAD", head]).status).toBe(0);
  const script = `rc=0; out="$(node "$ROOT/tests/review_source_probe.ts" discover github.com/acme/w "$1" "$2" sync "$3" 2>err)" || rc=$?
    printf '%s' "$out"; exit "$rc"`;
  const args = ["bash", "-c", script, "discover", join(dir, "entry.json"), source, backend];
  const { status, output } = run(args, { env: { GH_DIR: dir } });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : "";
  return { status, output, error: readFileSync(join(dir, "err"), "utf8"), calls, dir };
};

it("discover: the GitHub walk's stack carries its root PR's base as trunk", (ctx) => {
  const prs = [pr(1, "develop", "a"), pr(2, "a", "b"), pr(3, "b", "c")];
  const got = discover(ctx, { prs, entry: prs[1] });
  expect({ status: got.status, output: got.output, error: got.error }).toEqual({
    status: 0,
    output: '{"via":"github","trunk":"develop","numbers":[1,2,3]}',
    error: "",
  });
  expect(got.calls).toContain("gh repo view github.com/acme/w --json defaultBranchRef\n");
  expect(got.calls).toContain("gh pr view 1 -R github.com/acme/w --json baseRefName\n");
  // Entered at its root, the walk takes the entry's own base.
  const root = discover(ctx, { prs });
  expect(root).toMatchObject({ status: 0, output: '{"via":"github","trunk":"develop","numbers":[1,2,3]}' });
  expect(root.calls).not.toContain("gh pr view");
});

it("discover: a source's origin/HEAD is the trunk, without asking GitHub", (ctx) => {
  const prs = [pr(1, "release", "a"), pr(2, "a", "b")];
  const gh = '[ "$1" = api ] && { echo "[]"; exit 0; }';
  const got = discover(ctx, { prs, source: "src", head: "refs/remotes/origin/release", gh });
  expect({ status: got.status, output: got.output, error: got.error }).toEqual({
    status: 0,
    output: '{"via":"github","trunk":"release","numbers":[1,2]}',
    error: "",
  });
  expect(got.calls).not.toContain("repo view");
});

it("discover: a fork reviews the PR alone, and no default branch stops it", (ctx) => {
  const fork = [pr(1, "main", "a"), pr(2, "a", "b"), pr(3, "a", "c")];
  expect(discover(ctx, { prs: fork })).toMatchObject({
    status: 0,
    output: '{"via":"github","trunk":"main","numbers":[1]}',
    error: "branched stack; reviewing PR #1 alone\n",
  });
  const noTrunk = discover(ctx, { prs: fork, gh: '[ "$1" = repo ] && { echo "gh: down" >&2; exit 1; }' });
  expect(noTrunk).toMatchObject({
    status: 1,
    output: "",
    error: "gh: down\ncould not tell the trunk branch for github.com/acme/w\n",
  });
  expect(noTrunk.calls).not.toContain("pr list");
});

it("discover: Origin's stack is asked from an empty folder and keeps its trunk without refs/heads/", (ctx) => {
  const view = (members: string) => `echo '{"source":"origin","trunk":"refs/heads/main","members":[${members}]}'`;
  const member = (n: number, parent: string) => `{"branch":"b${n}","parent":"${parent}","number":${n}}`;
  const got = discover(ctx, {
    prs: [pr(2, "b1", "b2")],
    backend: "origin",
    origin: view([member(1, "main"), member(2, "b1")].join(",")),
  });
  expect({ status: got.status, output: got.output, error: got.error }).toEqual({
    status: 0,
    output: '{"via":"origin","trunk":"main","numbers":[1,2]}',
    error: "",
  });
  expect(got.calls).toBe("origin stack view 2 -R acme/w --json source,trunk,members in 0\n");
  expect(discover(ctx, { prs: [pr(5, "b1", "b5")], backend: "origin", origin: view(member(1, "main")) })).toMatchObject(
    {
      status: 1,
      output: "",
      error: "native stack omitted requested PR #5\n",
    },
  );
  // A failed view counts as failed even when it printed a stack.
  const good = view([member(1, "main"), member(2, "b1")].join(","));
  const fork = view([member(1, "main"), member(2, "main")].join(","));
  expect(discover(ctx, { prs: [pr(2, "main", "b2")], backend: "origin", origin: fork })).toMatchObject({
    status: 0,
    output: '{"via":"origin","trunk":"main","numbers":[2]}',
  });
  expect(
    discover(ctx, { prs: [pr(2, "b1", "b2")], backend: "origin", origin: `${good}; echo nope >&2; exit 3` }),
  ).toMatchObject({
    status: 1,
    output: "",
    error: "nope\n",
  });
});

it("discover: a gh stack error other than none stops discovery before the walk", (ctx) => {
  const got = discover(ctx, {
    prs: [pr(1, "main", "a")],
    source: "src",
    gh: '[ "$1" = api ] && { echo "gh: Unauthorized (HTTP 401)" >&2; exit 1; }',
  });
  expect({ status: got.status, output: got.output, error: got.error }).toMatchObject({
    status: 1,
    output: "",
    error: expect.stringContaining("GitHub stack discovery failed: gh: Unauthorized (HTTP 401)\n"),
  });
  expect(got.calls).not.toContain("pr list");
});
