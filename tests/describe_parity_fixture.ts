// Compare desc_template and desc_change with their Bash versions on real Git
// fixtures. Split the cases across files so tests/plan.sh can shard them.
import { afterEach, expect, it } from "@effect/vitest";
import { descChange, descTemplate, policyAt, type State } from "../src/describe.ts";
import { compact } from "../src/json.ts";
import type { Fixture } from "./parity_harness.ts";
import { bash, cleanup, compiledDescribe, fixture as newFixture, native, nativeRan } from "./parity_harness.ts";

export const posixOnly = it.skipIf(process.platform === "win32");

let f: Fixture;
export const fixture = (): Fixture => (f = newFixture());
afterEach(() => {
  if (f) {
    cleanup(f);
  }
});

// A bash function's printed JSON and stderr against the port's, or the same refusal.
const sameJson = (label: string, ran: ReturnType<typeof bash>, ts: { value: unknown; stderr: string }) => {
  const { value } = ts;
  if (typeof value === "object" && value !== null && "error" in value) {
    expect({ failed: ran.status !== 0, stderr: ran.stderr }, label).toEqual({
      failed: true,
      stderr: ts.stderr + (value.error === "" ? "" : `bercail describe: ${String(value.error)}\n`),
    });
    return;
  }
  expect(ts.stderr, `${label}: stderr`).toBe(ran.stderr);
  expect(`${compact(value)}\n`, label).toBe(ran.stdout);
};

export const checked = async (root: string, status: 0 | 1): Promise<State> => {
  const ran = await compiledDescribe("check", "--json", root);
  expect(ran).toMatchObject({ status, stderr: "" });
  return JSON.parse(ran.stdout);
};

export const compare = async (root: string, bases: ReadonlyArray<string> = []) => {
  const policy = await native(policyAt(root));
  const template = await nativeRan(descTemplate(root, policy));
  const bashTemplate = bash("desc_template", root);
  sameJson("desc_template", bashTemplate, {
    stderr: template.stderr,
    value: "pick" in template.value ? template.value.pick : template.value,
  });
  expect("status" in template.value ? template.value.status : 1, "desc_template's status").toBe(bashTemplate.status);
  for (const base of ["", ...bases]) {
    sameJson(`desc_change ${base}`, bash("desc_change", root, base), await nativeRan(descChange(root, policy, base)));
  }
};
