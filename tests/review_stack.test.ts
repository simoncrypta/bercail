// review-pr stack discovery (src/reviewStack.ts): the gh or Origin stack view linked
// from trunk, and the GitHub walk, as root-first PR numbers.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { nativeOrder } from "../src/reviewStack.ts";
import { isolate } from "./shell.ts";

const member = (branch: unknown, parent: unknown, number: unknown) => ({ branch, parent, number });

// As lib/stack.sh calls it, and as stack_discover reads it: stdout only on success.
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
