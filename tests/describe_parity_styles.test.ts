// src/describe.ts against lib/describe.sh (tests/describe_parity_fixture.ts): commit and
// PR styles, templates, and Conventional Commits.
import type { Fixture } from "./parity_harness.ts";
import { sh } from "./parity_harness.ts";
import { compare, fixture, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

// Templates in .github/ and docs/, and a described change: then each step's
// policy or frontmatter edit. The Conventional Commits case replays them all.
const templates = `mkdir -p .github/PULL_REQUEST_TEMPLATE docs
  printf '# Summary\\n\\nLoom:\\n\\n# Changes\\n' >.github/PULL_REQUEST_TEMPLATE/feature.md
  printf '# Bug\\n\\nSteps:\\n' >.github/PULL_REQUEST_TEMPLATE/bug.md
  printf '# Root\\n' >docs/PULL_REQUEST_TEMPLATE.md
  git add -A && git commit -qm templates
  change; evidence; printf '# Summary\\n\\nAdds.\\n\\nLoom: yes\\n\\n# Changes\\n\\nOne.\\n' | description 'feat: add'`;
const styleSteps = [
  "git rm -q docs/PULL_REQUEST_TEMPLATE.md && evidence",
  "sed -i '2a template: .github/PULL_REQUEST_TEMPLATE/feature.md' .bercail/description.md",
  "sed -i 's|^template: .*|template: docs/other.md|' .bercail/description.md",
  "mkdir -p .bercail docs && printf 'pr_template = \"docs/pr.md\"\\n' >.bercail/policy.toml && printf '# Ours\\n\\nNotes:\\n' >docs/pr.md",
  "printf 'pr_template = \"docs/none.md\"\\n' >.bercail/policy.toml",
  "printf 'pr_template = \"none\"\\n' >.bercail/policy.toml",
  "printf 'integrate = \"direct\"\\n' >.bercail/policy.toml",
];

posixOnly(
  "parity: commit and pr styles, templates and their choices",
  async () => {
    f = fixture();
    sh(templates, f.repo);
    await compare(f.repo);
    for (const step of styleSteps) {
      sh(step, f.repo);
      await compare(f.repo);
    }
  },
  120_000,
);

posixOnly(
  "parity: Conventional Commits from commitlint's config files and package.json",
  async () => {
    f = fixture();
    for (const step of [templates, ...styleSteps]) {
      sh(step, f.repo);
    }
    const titles = ["feat(x): add", "Add a line", "fix!: break", "feat(a\\\\b): x", "feat(): x"];
    for (const [i, setup] of [
      "printf '{}' >commitlint.config.js",
      "rm commitlint.config.js && ln -s gone .commitlintrc.yml",
      "rm .commitlintrc.yml && printf '{\"commitlint\": {}}' >package.json",
      "printf '[\"commitlint\"]' >package.json",
    ].entries()) {
      sh(setup, f.repo);
      for (const title of i === 0 ? titles : titles.slice(0, 2)) {
        sh(`sed -i "s|^title: .*|title: ${title}|" .bercail/description.md`, f.repo);
        await compare(f.repo);
      }
    }
  },
  120_000,
);
