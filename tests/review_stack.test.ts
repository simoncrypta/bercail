// review-pr stack discovery's native order: the gh or Origin stack view, linked
// from trunk, as root-first PR numbers (src/reviewStack.ts).
import { readFileSync } from "node:fs";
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
