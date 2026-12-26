import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import type { Fixture } from "./parity_harness.ts";
import { compiledDescribe, sh } from "./parity_harness.ts";
import { checked, expectChange, expectTemplate, fixture, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

posixOnly("parity: no description, with and without a staged change, and a folder outside the repo", async () => {
  f = fixture();
  await expectTemplate(f.repo, null);
  await expectChange(f.repo, { files: 0, lines: 0 });
  sh("change; printf 'scratch\\n' >untracked.txt", f.repo);
  await expectChange(f.repo, {});
  const fails = [`no ${f.repo}/.bercail/description.md: run /validate`];
  expect(await checked(f.repo, 1)).toMatchObject({ stale: true, tree: null, fails, warns: [] });
  expect(await compiledDescribe("check", f.dir)).toEqual({
    status: 1,
    stdout: "",
    stderr: `bercail describe: ${f.dir} is not a git checkout\n`,
  });
});

posixOnly("parity: a stamped description, fresh, stale, and with no title, tree or body", async () => {
  f = fixture();
  sh("change; evidence; plain_body | description 'file: add a line'; stamp", f.repo);
  expect((await checked(f.repo, 0)).stale).toBe(false);
  sh("change again", f.repo);
  expect(await checked(f.repo, 1)).toMatchObject({ stale: true, change: { lines: 2 } });
  sh("printf -- '---\\ntree: abc\\n---\\n\\n\\n' >.bercail/description.md", f.repo);
  expect((await checked(f.repo, 1)).fails).toContain("the body is empty");
  sh("printf 'no frontmatter\\n\\nbody\\n' >.bercail/description.md", f.repo);
  expect((await checked(f.repo, 1)).fails).toEqual([
    "no title: put title: <intent, 72 characters or fewer> in the frontmatter",
    unstamped,
    badEvidence(),
  ]);
  sh(
    "printf -- '---\\ntitle:   spaced: colon  \\ntitle: second\\n---\\n\\n\\nbody\\n---\\nmore' >.bercail/description.md",
    f.repo,
  );
  expect((await checked(f.repo, 1)).title).toBe("spaced: colon");
});

posixOnly("parity: lockfiles, linguist-generated and binary files, a rename, and high_stakes hits", async () => {
  f = fixture();
  vi.stubEnv("LC_ALL", "C");
  sh(
    String.raw`committed_policy 'high_stakes = """\nlib/**\n*.sh\n# not a glob\n"""\ndiff_budget = 5\n'
      printf 'gen.js linguist-generated\nother.js -linguist-generated\nmore.js linguist-generated=true\n' >.gitattributes
      seq 1 3 >notes.txt; seq 1 90 >package-lock.json; mkdir -p sub lib; seq 1 9 >sub/yarn.lock
      seq 1 90 >gen.js; seq 1 2 >other.js; seq 1 4 >more.js; printf '\0\1\2' >logo.bin
      printf 'x\n' >lib/a.sh; printf 'y\n' >'lib/é b.sh'; printf 'z\n' >run.sh
      git add -A; git mv file.txt renamed.txt
      evidence; plain_body | description 'notes: add lines'`,
    f.repo,
  );
  const stamped = await compiledDescribe("stamp", f.repo);
  expect(stamped).toMatchObject({ status: 0, stderr: "" });
  expect(stamped.stdout).toBe(
    `stamped .bercail/description.md: pr style, tree ${sh("git write-tree", f.repo).slice(0, 12)}\n` +
      "the change: 11 lines in 7 files (5 more left out: lockfiles, generated or binary), stakes high: " +
      '"lib/\\303\\251 b.sh", lib/a.sh, run.sh; the person reviews it before it is committed or merged\n',
  );
  const policy = ".bercail/policy.toml";
  const high = { stakes: "high", review: "required", diff_budget: 5 } as const;
  const staged = {
    ...high,
    files: 12,
    lines: 11,
    left_out: { files: 5, lines: 193 },
    high_stakes: ['"lib/\\303\\251 b.sh"', "lib/a.sh", "run.sh"],
    over_budget: true,
  };
  const both = { ...staged, files: 13, lines: 17, high_stakes: [policy, ...staged.high_stakes].sort() };
  await expectChange(f.repo, staged);
  await expectChange(f.repo, staged, "HEAD");
  await expectChange(f.repo, both, "HEAD~1");
  const errors = sh(`git diff --cached nonsense 2>&1 || :; git diff --quiet nonsense -- ${policy} 2>&1 || :`, f.repo);
  await expectChange(f.repo, { ...high, files: 0, lines: 0, high_stakes: [policy] }, "nonsense", errors);
  sh("git commit -qm all", f.repo);
  await expectChange(f.repo, { files: 0, lines: 0, diff_budget: 5 });
  await expectChange(f.repo, staged, "HEAD~1");
  await expectChange(f.repo, both, "HEAD~2");
});

// A described change with no evidence yet: the evidence cases write their own.
const described = (repo: string) => {
  sh("change; plain_body | description 'file: add a line'", repo);
  return sh("git write-tree", repo).trim();
};
const writeEvidence = (value: unknown) => writeFileSync(join(f.repo, ".bercail/validate.json"), JSON.stringify(value));
const check = (e: string, extra: Record<string, unknown> = {}) => ({
  kind: "test",
  command: "bash tests/run.sh",
  exit_code: 0,
  evidence: e,
  ...extra,
});
const badEvidence = () =>
  `${f.repo}/.bercail/validate.json does not record checks for tree : {tree, checks: [{kind, command, exit_code, evidence}]}`;
const unstamped = "not stamped: run bercail describe stamp";

posixOnly("parity: evidence missing, not JSON, and for another tree", async () => {
  f = fixture();
  described(f.repo);
  expect((await checked(f.repo, 1)).fails).toEqual([
    unstamped,
    `no ${f.repo}/.bercail/validate.json: /validate records its checks there`,
  ]);
  writeFileSync(join(f.repo, ".bercail/validate.json"), "not json");
  expect((await compiledDescribe("stamp", f.repo)).status).toBe(1);
  expect((await checked(f.repo, 1)).fails).toEqual([unstamped, badEvidence()]);
  writeEvidence({ tree: "0000", checks: [check("ok")] });
  expect((await compiledDescribe("stamp", f.repo)).status).toBe(1);
  expect((await checked(f.repo, 1)).fails).toEqual([unstamped, badEvidence()]);
});

posixOnly("parity: evidence with no checks, or a check whose kind is empty", async () => {
  f = fixture();
  const tree = described(f.repo);
  for (const bad of [
    { tree, checks: [] },
    { tree, checks: [{ ...check("ok"), kind: "" }] },
  ]) {
    writeEvidence(bad);
    expect((await compiledDescribe("stamp", f.repo)).status).toBe(1);
    expect((await checked(f.repo, 1)).fails).toEqual([unstamped, badEvidence()]);
  }
});

posixOnly("parity: evidence with a string exit code, or an array for its object", async () => {
  f = fixture();
  const tree = described(f.repo);
  for (const bad of [{ tree, checks: [{ ...check("ok"), exit_code: "0" }] }, [{ tree }]]) {
    writeEvidence(bad);
    expect((await compiledDescribe("stamp", f.repo)).status).toBe(1);
    expect((await checked(f.repo, 1)).fails).toEqual([unstamped, badEvidence()]);
  }
});

posixOnly("parity: evidence failing, and naming files there and gone", async () => {
  f = fixture();
  const tree = described(f.repo);
  sh(
    `mkdir -p .bercail/verify "${f.dir}/out" && : >.bercail/verify/tests.out && : >"${f.dir}/out/a.log" && : >"$HOME/home.log"`,
    f.repo,
  );
  const live = sh(`"$ROOT/bin/bercail" scratch dir ${process.pid}`, f.repo);
  writeEvidence({
    tree,
    checks: [
      check(".bercail/verify/tests.out: 3 passed"),
      check(".bercail/verify/gone.out, then more."),
      check(`${f.dir}/out/{a,b}.log; both`),
      check(`${f.dir}/out/{}.log`),
      check(`${f.dir}/out/*.log`),
      check("~/home.log: ok"),
      check("~/gone.log: ok"),
      check("../up/gone.log"),
      check("inline/same-script: 26 ms"),
      check(`${live}/gone.log`),
      check(`${f.dir}/scratch/424242/gone.log`),
      check(`${f.dir}/scratch/424242`),
      check(`${f.dir}/scratch/x1/gone.log`),
      check("./tab\tgone.log", { command: "back\\slash\tand tab" }),
      check("all passed", { exit_code: 3, command: "two\nlines" }),
      check("fine", { exit_code: 1, expect: "fail" }),
      check("fine", { exit_code: 2.5 }),
    ],
  });
  const missing = (path: string, command = "bash tests/run.sh") =>
    `the evidence file ${path} of \`${command}\` does not exist: rerun the check and point its evidence at the output`;
  expect(await checked(f.repo, 1)).toMatchObject({
    fails: [
      unstamped,
      missing(".bercail/verify/gone.out"),
      missing(`${f.dir}/out/b.log`),
      missing("~/gone.log"),
      missing("../up/gone.log"),
      missing(`${live}/gone.log`),
      `the evidence file ${f.dir}/scratch/424242/gone.log of \`bash tests/run.sh\` does not exist: its per-process scratch folder is gone. Bercail clears it when the agent exits, including on desk restart. Rerun /validate with logs under .bercail/verify/`,
      missing(`${f.dir}/scratch/424242`),
      missing(`${f.dir}/scratch/x1/gone.log`),
      missing("./tab", String.raw`back\\slash\tand tab`),
    ],
    warns: [
      "the check `two",
      'lines` exited 3: say so in the validation, or mark it "expect": "fail" when it is meant to fail',
      'the check `bash tests/run.sh` exited 2.5: say so in the validation, or mark it "expect": "fail" when it is meant to fail',
    ],
  });
  expect((await compiledDescribe("stamp", f.repo)).status).toBe(0);
});
