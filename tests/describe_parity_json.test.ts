// src/describe.ts against lib/describe.sh (tests/describe_parity_fixture.ts): validate.json
// and package.json read as jq reads them, and a 12 MB string in validate.json.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import type { Fixture } from "./parity_harness.ts";
import { compiledDescribe, sh } from "./parity_harness.ts";
import { compare, fixture, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

// A stamped change whose validate.json each EDIT rewrites, compared after
// each: body refuses only a file jq refuses.
const jqReadsEvidence = async (edits: ReadonlyArray<readonly [string, (good: string) => string]>) => {
  f = fixture();
  sh("change; evidence; plain_body | description 'file: add a line'; stamp", f.repo);
  const evidence = join(f.repo, ".bercail/validate.json");
  const good = readFileSync(evidence, "utf8");
  for (const [what, edit] of edits) {
    writeFileSync(evidence, edit(good));
    await compare(f.repo);
    const status = what.startsWith("a lone high escape") || what.startsWith("a malformed") ? 1 : 0;
    expect((await compiledDescribe("body", f.repo)).status, what).toBe(status);
    expect((await compiledDescribe("stamp", f.repo)).status, what).toBe(status);
  }
};

posixOnly("parity: validate.json read as jq reads it: surrogate escapes", async () => {
  // A high surrogate escape no low one follows: jq refuses the file, so nothing prints.
  // A lone low one reads fine.
  await jqReadsEvidence([
    ["a lone high escape", (good) => good.replace('"all passed"', String.raw`"all \ud800"`)],
    ["a lone low escape", (good) => good.replace('"all passed"', String.raw`"all \udc00"`)],
    [
      "a lone high escape a later member replaces",
      (good) => good.replace(/}\s*$/, String.raw`,"note":"\ud800","note":"text"}` + "\n"),
    ],
  ]);
});

posixOnly("parity: validate.json read as jq reads it: an unused number past a double", async () => {
  await jqReadsEvidence([
    ["a number past a double", (good) => good.replace(/}\s*$/, ',"unused":1e309}\n')],
    ["a negative number past a double", (good) => good.replace(/}\s*$/, ',"unused":-1e309}\n')],
  ]);
});

posixOnly("parity: validate.json read as jq reads it: malformed numbers", async () => {
  await jqReadsEvidence([
    ["a malformed exit code", (good) => good.replace(/"exit_code": ?0/, '"exit_code":1e')],
    ["a malformed unused number", (good) => good.replace(/}\s*$/, ',"unused":1e}\n')],
    ["a malformed sum", (good) => good.replace(/}\s*$/, ',"unused":1-2}\n')],
  ]);
});

posixOnly(
  "parity: package.json is one JSON value; an unrelated member nested deep still leaves its commitlint",
  async () => {
    f = fixture();
    // Two values: no package file at all, so no commitlint, in both.
    sh(`printf '{}\n{"commitlint":{}}\n' >package.json; git add package.json; git commit -qm pkg`, f.repo);
    sh("change; evidence; plain_body | description 'subject'; stamp", f.repo);
    await compare(f.repo);
    expect((await compiledDescribe("body", f.repo)).status, "not Conventional Commits").toBe(0);
    // One value, with commitlint and a member 3,000 arrays deep: Conventional Commits, so 'subject' fails.
    const deep = `${"[".repeat(3000)}0${"]".repeat(3000)}`;
    writeFileSync(join(f.repo, "package.json"), `{"commitlint":{},"more":${deep}}\n`);
    sh(
      "git add package.json; git commit -qm deep; change again; evidence; plain_body | description 'subject'; stamp",
      f.repo,
    );
    await compare(f.repo);
    expect((await compiledDescribe("commit", f.repo)).status, "Conventional Commits").toBe(1);
    // The same member in validate.json is no reason to refuse it.
    const evidence = join(f.repo, ".bercail/validate.json");
    writeFileSync(join(f.repo, "package.json"), "{}\n");
    sh(
      "git add package.json; git commit -qm flat; change more; evidence; plain_body | description 'subject'; stamp",
      f.repo,
    );
    writeFileSync(evidence, readFileSync(evidence, "utf8").replace(/}\s*$/, `,"more":${deep}}\n`));
    await compare(f.repo);
    expect((await compiledDescribe("commit", f.repo)).status, "deep evidence").toBe(0);
    expect((await compiledDescribe("stamp", f.repo)).status, "deep evidence").toBe(0);
  },
);

posixOnly("a 12 MB string in validate.json, plain or with an escape, still lets commit print", async () => {
  f = fixture();
  sh("change; evidence; plain_body | description 'subject'; stamp", f.repo);
  const evidence = join(f.repo, ".bercail/validate.json");
  const good = readFileSync(evidence, "utf8");
  for (const [what, value] of [
    ["plain", "a".repeat(12_000_000)],
    ["with an escape", `${"a".repeat(12_000_000)}\\u00e9`],
  ] as const) {
    writeFileSync(evidence, good.replace(/}\s*$/, `,"unused":"${value}"}\n`));
    expect(await compiledDescribe("commit", f.repo), what).toEqual({
      status: 0,
      stdout: `subject\n\n${sh("plain_body", f.repo)}\nWritten with bercail; not yet reviewed\n`,
      stderr: "",
    });
  }
  sh(`printf '{"commitlint":{}}\n' >package.json`, f.repo);
  expect(await compiledDescribe("commit", f.repo)).toEqual({
    status: 1,
    stdout: "",
    stderr:
      "fail: this repo uses Conventional Commits (commitlint): the title must read type(scope): subject\n" +
      "warn: changes outside the index are not in the described tree: git add them, or keep them out of the change\n" +
      "bercail describe: not printing a description that fails the check\n",
  });
});
