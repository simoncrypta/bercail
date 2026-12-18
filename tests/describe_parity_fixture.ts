// The shared harness of the tests/describe_parity*.test.ts files: src/describe.ts
// against lib/describe.sh while both exist: desc_template, desc_change and desc_state
// value for value, and the commands check, template, title, body, commit and stamp
// byte for byte (stdout, stderr, exit status, and what stamp writes), on fixture repos
// built with real git. A case makes its repo with fixture(), which compare's snapshot
// copies; importing this file registers the afterEach that removes it, for the
// importing file's tests. The cases are split over files so that tests/plan.sh can
// deal them to different CI shards: together they took up to 480 seconds on CI in
// one file.
import { cpSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "@effect/vitest";
import { descChange, descState, descTemplate, policyAt } from "../src/describe.ts";
import { compact } from "../src/json.ts";
import type { Fixture } from "./parity_harness.ts";
import {
  bash,
  bashDescribe,
  bashDescribeEach,
  cleanup,
  compiledDescribe,
  fixture as newFixture,
  native,
  nativeRan,
  sh,
} from "./parity_harness.ts";

export const posixOnly = it.skipIf(process.platform === "win32");

// The fixture of the case under way, for compare's snapshot and the afterEach.
let f: Fixture;
export const fixture = (): Fixture => (f = newFixture());
afterEach(() => {
  if (f) {
    cleanup(f);
    // compare's snapshot, when a case failed before it put it back.
    rmSync(`${f.dir}.snapshot`, { recursive: true, force: true });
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

// What stamp wrote: the description, its mode, and info/exclude.
const written = (root: string) => {
  const exclude = sh("git rev-parse --path-format=absolute --git-path info/exclude", root).trim();
  const read = (path: string) => {
    try {
      return { text: readFileSync(path, "latin1"), mode: statSync(path).mode & 0o777 };
    } catch {
      return undefined;
    }
  };
  return { description: read(join(root, ".bercail/description.md")), exclude: read(exclude) };
};

// Everything at ROOT, the port against bash: the functions, then the commands
// check and template, then stamp on the same tree twice, put back in between.
// With snapshot false, stamp's output is compared but not what it wrote: a
// fixture that cannot be copied (an unreadable index) runs it twice in place.
export const compare = async (root: string, bases: ReadonlyArray<string> = [], snapshot = true) => {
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
  const state = await nativeRan(descState(root));
  const value = "state" in state.value ? state.value.state : state.value;
  sameJson("desc_state", bash("desc_state", root), { stderr: state.stderr, value });
  const commands = [
    ["check"],
    ["check", "--json"],
    ["template"],
    ["template", "--json"],
    ["title"],
    ["body"],
    ["commit"],
    ["commit", "--reviewed-by", "Simon"],
    ["body", "--checkpoints", "HEAD~1"],
  ];
  const byBashEach = bashDescribeEach(root, commands);
  for (const [i, words] of commands.entries()) {
    const [sub = "", ...rest] = words;
    expect(await compiledDescribe(sub, ...rest, root), words.join(" ")).toEqual(byBashEach[i]);
  }
  if (!snapshot) {
    expect(await compiledDescribe("stamp", root), "stamp").toEqual(bashDescribe(root, "stamp", root));
    return value;
  }
  // Stamp twice from one snapshot of the whole fixture: bash's, then the port's.
  const copy = `${f.dir}.snapshot`;
  cpSync(f.dir, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  const restore = () => {
    rmSync(f.dir, { recursive: true, force: true });
    cpSync(copy, f.dir, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  };
  const byBash = bashDescribe(root, "stamp", root);
  const bashWrote = written(root);
  restore();
  const byPort = await compiledDescribe("stamp", root);
  expect(byPort, "stamp").toEqual(byBash);
  expect(written(root), "what stamp wrote").toEqual(bashWrote);
  restore();
  rmSync(copy, { recursive: true, force: true });
  return value;
};
