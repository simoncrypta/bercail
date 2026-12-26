import { afterEach, expect, it } from "@effect/vitest";
import { type Change, descChange, policyAt, type State } from "../src/describe.ts";
import { compact } from "../src/json.ts";
import type { Fixture } from "./parity_harness.ts";
import { cleanup, compiledDescribe, fixture as newFixture, native, nativeRan } from "./parity_harness.ts";

export const posixOnly = it.skipIf(process.platform === "win32");

let f: Fixture;
export const fixture = (): Fixture => (f = newFixture());
afterEach(() => {
  if (f) {
    cleanup(f);
  }
});

export const checked = async (root: string, status: 0 | 1): Promise<State> => {
  const ran = await compiledDescribe("check", "--json", root);
  expect(ran).toMatchObject({ status, stderr: "" });
  return JSON.parse(ran.stdout);
};

export const expectTemplate = async (root: string, template: string | null, choices: string[] = []) => {
  expect(await compiledDescribe("template", "--json", root)).toEqual({
    status: 0,
    stderr: "",
    stdout: `${JSON.stringify({ template, choices })}\n`,
  });
};

export const policyEdit = { stakes: "high", high_stakes: [".bercail/policy.toml"], review: "required" } as const;

// A plain `change` stages one line. A base can name any revision, not just a stamped commit.
export const expectChange = async (root: string, expected: Partial<Change>, base = "", stderr = "") => {
  const ran = await nativeRan(descChange(root, await native(policyAt(root)), base));
  const change: Change = {
    files: 1,
    lines: 1,
    left_out: { files: 0, lines: 0 },
    stakes: "low",
    high_stakes: [],
    against: null,
    review: "optional",
    diff_budget: 400,
    over_budget: false,
    ...expected,
  };
  expect(ran.stderr, base).toBe(stderr);
  expect(compact(ran.value), base).toBe(JSON.stringify(change));
};
