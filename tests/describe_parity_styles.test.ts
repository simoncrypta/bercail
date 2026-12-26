import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import { compiledDescribe, sh } from "./parity_harness.ts";
import { checked, expectChange, expectTemplate, fixture, policyEdit, posixOnly } from "./describe_parity_fixture.ts";

// Each case replays the earlier edits to the same pending change.
const templates = `mkdir -p .github/PULL_REQUEST_TEMPLATE docs
  printf '# Summary\\n\\nLoom:\\n\\n# Changes\\n' >.github/PULL_REQUEST_TEMPLATE/feature.md
  printf '# Bug\\n\\nSteps:\\n' >.github/PULL_REQUEST_TEMPLATE/bug.md
  printf '# Root\\n' >docs/PULL_REQUEST_TEMPLATE.md
  git add -A && git commit -qm templates
  change; evidence; printf '# Summary\\n\\nAdds.\\n\\nLoom: yes\\n\\n# Changes\\n\\nOne.\\n' | description 'feat: add'`;
const templateSteps = [
  templates,
  "git rm -q docs/PULL_REQUEST_TEMPLATE.md && evidence",
  "sed -i '2a template: .github/PULL_REQUEST_TEMPLATE/feature.md' .bercail/description.md",
  "sed -i 's|^template: .*|template: docs/other.md|' .bercail/description.md",
];
const policySteps = [
  "mkdir -p .bercail docs && printf 'pr_template = \"docs/pr.md\"\\n' >.bercail/policy.toml && printf '# Ours\\n\\nNotes:\\n' >docs/pr.md",
  "printf 'pr_template = \"docs/none.md\"\\n' >.bercail/policy.toml",
  "printf 'pr_template = \"none\"\\n' >.bercail/policy.toml",
  "printf 'integrate = \"direct\"\\n' >.bercail/policy.toml",
];

posixOnly("stamp: use the PR template unless the frontmatter names another; drop it for a commit", async () => {
  const { repo } = fixture();
  sh(templates, repo);
  const file = join(repo, ".bercail/description.md");
  const draft = readFileSync(file, "utf8");
  const tree = sh("git write-tree", repo).trim();
  const choice = ".github/PULL_REQUEST_TEMPLATE/feature.md";
  for (const template of ["docs/PULL_REQUEST_TEMPLATE.md", choice]) {
    if (template === choice) writeFileSync(file, draft.replace("title:", `template: ${choice}\ntitle:`));
    expect(await compiledDescribe("stamp", repo)).toEqual({
      status: 0,
      stderr: "",
      stdout: `stamped .bercail/description.md: pr style, tree ${tree.slice(0, 12)}, template ${template}\nthe change: 1 line in 1 file, stakes low\n`,
    });
    expect(readFileSync(file, "utf8")).toContain(`\ntemplate: ${template}\n`);
  }
  sh(policySteps[3], repo);
  expect((await compiledDescribe("stamp", repo)).status).toBe(0);
  expect(readFileSync(file, "utf8")).not.toMatch(/^template:/m);
});

const options = [".github/PULL_REQUEST_TEMPLATE/bug.md", ".github/PULL_REQUEST_TEMPLATE/feature.md"];
const unstamped = "not stamped: run bercail describe stamp";
posixOnly("parity: PR templates in docs and .github, and the frontmatter choice", async () => {
  const { repo } = fixture();
  const choices = options.join(", ");
  const expected = [
    ["docs/PULL_REQUEST_TEMPLATE.md", 'the template section "Root" is missing'],
    [null, `pick a template: template: <one of ${choices}> in the frontmatter`],
    [".github/PULL_REQUEST_TEMPLATE/feature.md"],
    [null, `the template docs/other.md is not this repo's: ${choices}`],
  ];
  for (const [i, step] of templateSteps.entries()) {
    sh(step, repo);
    await expectTemplate(repo, i === 0 ? "docs/PULL_REQUEST_TEMPLATE.md" : null, options);
    await expectChange(repo, i === 0 ? {} : { files: 2, lines: 2 });
    const [template, ...errors] = expected[i];
    expect(await checked(repo, 1)).toMatchObject({ template, fails: [unstamped, ...errors] });
  }
});

posixOnly("parity: PR template overrides and direct integration in policy", async () => {
  const { repo } = fixture();
  for (const step of templateSteps) {
    sh(step, repo);
  }
  const invalid = "the template docs/other.md is not this repo's: ";
  for (const step of policySteps) {
    sh(step, repo);
    await expectChange(repo, { ...policyEdit, files: 2, lines: 2 });
    if (step === policySteps[0]) {
      await expectTemplate(repo, "docs/pr.md");
      const state = await checked(repo, 1);
      expect(state.fails).toEqual([unstamped, invalid + "docs/pr.md", 'the template section "Ours" is missing']);
      expect(state.warns).toContain('the template line "Notes:" was dropped');
    } else if (step === policySteps[1]) {
      const stderr = `bercail describe: the policy's pr_template docs/none.md is not a file in ${repo}\n`;
      expect(await compiledDescribe("template", "--json", repo)).toEqual({ status: 1, stdout: "", stderr });
      expect(await compiledDescribe("check", "--json", repo)).toEqual({ status: 1, stdout: "", stderr });
      expect(await compiledDescribe("stamp", repo)).toEqual({ status: 1, stdout: "", stderr });
    } else if (step === policySteps[2]) {
      await expectTemplate(repo, null);
      expect((await checked(repo, 1)).fails).toEqual([unstamped, invalid + "it has none"]);
    } else {
      await expectTemplate(repo, null, options);
    }
  }
  expect((await checked(repo, 1)).fails).toEqual([unstamped]);
});

const commitlintConfig = "printf '{}' >commitlint.config.js";
const compareTitles = async (setup: string, rejected = "Add a line", titles = ["feat(x): add", "Add a line"]) => {
  const { repo } = fixture();
  for (const step of [...templateSteps, ...policySteps, setup]) {
    sh(step, repo);
  }
  sh("stamp", repo);
  const path = join(repo, ".bercail/description.md");
  const description = readFileSync(path, "utf8");
  for (const title of titles) {
    writeFileSync(
      path,
      description.replace(/^title: .*/m, () => `title: ${title}`),
    );
    const error = "this repo uses Conventional Commits (commitlint): the title must read type(scope): subject";
    const fails = title === rejected ? [error] : [];
    expect(await checked(repo, title === rejected ? 1 : 0)).toMatchObject({ title, fails });
  }
};

posixOnly("parity: Conventional Commits from commitlint.config.js", () => compareTitles(commitlintConfig));

posixOnly("parity: breaking changes and unusual scopes with commitlint.config.js", () =>
  compareTitles(commitlintConfig, "feat(): x", ["fix!: break", String.raw`feat(a\b): x`, "feat(): x"]),
);

posixOnly("parity: a dangling .commitlintrc.yml symlink", () => compareTitles("ln -s gone .commitlintrc.yml", ""));

posixOnly("parity: Conventional Commits from a commitlint key in package.json", () =>
  compareTitles("printf '{\"commitlint\": {}}' >package.json"),
);

posixOnly("parity: a package.json array containing commitlint", () =>
  compareTitles("printf '[\"commitlint\"]' >package.json", ""),
);
