// src/describe.ts against lib/describe.sh (tests/describe_parity_fixture.ts): commit and
// PR styles, templates, and Conventional Commits.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@effect/vitest";
import { sh } from "./parity_harness.ts";
import { compare, fixture, posixOnly } from "./describe_parity_fixture.ts";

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

posixOnly("parity: PR templates in docs and .github, and the frontmatter choice", async () => {
  const { repo } = fixture();
  for (const step of templateSteps) {
    sh(step, repo);
    await compare(repo);
  }
});

posixOnly("parity: PR template overrides and direct integration in policy", async () => {
  const { repo } = fixture();
  for (const step of templateSteps) {
    sh(step, repo);
  }
  for (const step of policySteps) {
    sh(step, repo);
    await compare(repo);
  }
});

const commitlintConfig = "printf '{}' >commitlint.config.js";
const compareTitles = async (setup: string, titles = ["feat(x): add", "Add a line"]) => {
  const { repo } = fixture();
  for (const step of [...templateSteps, ...policySteps, setup]) {
    sh(step, repo);
  }
  const path = join(repo, ".bercail/description.md");
  const description = readFileSync(path, "utf8");
  for (const title of titles) {
    writeFileSync(
      path,
      description.replace(/^title: .*/m, () => `title: ${title}`),
    );
    expect(await compare(repo)).toMatchObject({ title });
  }
};

posixOnly("parity: Conventional Commits from commitlint.config.js", () => compareTitles(commitlintConfig));

posixOnly("parity: breaking changes and unusual scopes with commitlint.config.js", () =>
  compareTitles(commitlintConfig, ["fix!: break", String.raw`feat(a\b): x`, "feat(): x"]),
);

posixOnly("parity: a dangling .commitlintrc.yml symlink", () => compareTitles("ln -s gone .commitlintrc.yml"));

posixOnly("parity: Conventional Commits from a commitlint key in package.json", () =>
  compareTitles("printf '{\"commitlint\": {}}' >package.json"),
);

posixOnly("parity: a package.json array containing commitlint", () =>
  compareTitles("printf '[\"commitlint\"]' >package.json"),
);
