// policyJson (src/policy.ts) against lib/policy.sh's policy_json, value for
// value and warning for warning, less the brief and prompt texts: no policy,
// trusted, untrusted, local overrides, each bad value, and a worktree whose
// main checkout is elsewhere. Then the rule the guard relies on: a value from
// an untrusted repo file that would loosen it falls back to the default, for
// every key of looser, and a tighter one applies.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "@effect/vitest";
import type { PolicyJson } from "../src/policy.ts";
import { DEFAULTS, looser, POLICY_DEFAULTS, policyJson } from "../src/policy.ts";
import type { Fixture } from "./parity_harness.ts";
import { cleanup, fixture, native, ROOT, sh } from "./parity_harness.ts";

const posixOnly = it.skipIf(process.platform === "win32");

let f: Fixture | undefined;
afterEach(() => {
  if (f) {
    cleanup(f);
  }
  f = undefined;
});

// policy_json's and policyJson's answer for DIR: the same JSON and the same warnings.
const same = async (dir: string) => {
  const sh_ = spawnSync("bash", ["-o", "pipefail", "-c", 'source "$0/lib/policy.sh"; policy_json "$1"', ROOT, dir], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    encoding: "utf8",
  });
  const ts = await native(policyJson(dir));
  if ("error" in ts) {
    expect({ status: sh_.status, stderr: sh_.stderr }).toEqual({ status: 1, stderr: `${ts.error}\n` });
    return undefined;
  }
  expect(sh_.status, sh_.stderr).toBe(0);
  const { brief: _brief, prompt: _prompt, ...rest } = JSON.parse(sh_.stdout);
  expect(ts.json, "the JSON").toEqual(rest);
  expect(ts.warnings.map((w) => `${w}\n`).join(""), "the warnings").toBe(sh_.stderr);
  return ts.json;
};

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

posixOnly("parity: no policy file is the defaults, and a folder that is no checkout says so", async () => {
  f = fixture();
  const json = await same(f.repo);
  expect(json?.policy).toEqual(POLICY_DEFAULTS);
  expect(json?.file).toBe("");
  await same(f.dir);
});

posixOnly("parity: a trusted file applies whole; untrusted, its looser values fall back and are listed", async () => {
  f = fixture();
  const policy = join(f.repo, ".bercail/policy.toml");
  write(
    policy,
    [
      "# team policy",
      "push = 'main'   # no prompt",
      'integrate = "direct"',
      "pr_draft = true",
      'release = "Bump \\"VERSION\\", then tag v*."',
      "agent_may_release = true",
      "merge_reversible = true",
      "rebase_keeps_pick = true",
      'rules = """',
      "Use gh, never gt.",
      'Simon merges."""',
      'pr_template = "docs/pr.md"',
      'provenance = "trailer"',
      'review = "none"',
      'high_stakes = """',
      "  lib/",
      "  # comment",
      "",
      'install.sh"""',
      "diff_budget = 900",
      "review_budget = 2000",
      'required_ci = [".github/workflows/ci.yml"]',
      'shep_may_run = ["cleanup", "land ref delete", "trail link"]',
      'production_scripts = ["bin/deploy"]',
      "",
    ].join("\n"),
  );
  const untrusted = await same(f.repo);
  expect(untrusted?.trusted).toBe(false);
  expect(untrusted?.untrusted).toEqual([
    "push",
    "agent_may_release",
    "merge_reversible",
    "rebase_keeps_pick",
    "review",
    "diff_budget",
    "review_budget",
    "required_ci",
    "shep_may_run",
  ]);
  sh(`trust "$(pwd -P)" .bercail/policy.toml`, f.repo);
  const trusted = await same(f.repo);
  expect([trusted?.trusted, trusted?.untrusted, trusted?.policy.push]).toEqual([true, [], "main"]);
  // An edit goes back to asking.
  writeFileSync(policy, 'push = "branch"\n');
  expect((await same(f.repo))?.untrusted).toEqual(["push"]);
});

posixOnly("parity: a trust file a hand edit left with a BOM still trusts, as jq reads it", async () => {
  f = fixture();
  write(join(f.repo, ".bercail/policy.toml"), "push = 'main'\n");
  sh(
    `trust "$(pwd -P)" .bercail/policy.toml && t="$XDG_STATE_HOME/bercail/policy-trust.json" && { printf '\\xef\\xbb\\xbf'; cat "$t"; } >"$t.new" && mv "$t.new" "$t"`,
    f.repo,
  );
  const json = await same(f.repo);
  expect([json?.trusted, json?.untrusted, json?.policy.push]).toEqual([true, [], "main"]);
});

posixOnly("parity: each bad value, unknown key, raw value and unreadable line warns and is left out", async () => {
  f = fixture();
  write(
    join(f.repo, ".bercail/policy.toml"),
    [
      'push = "always"',
      "push = 'main'",
      'push = "nope"',
      'merge = "yes"',
      "integrate = maybe",
      "pr_draft = 1",
      "release = true",
      'provenance = "always"',
      'pr_template = "../elsewhere.md"',
      'pr_template = "/etc/x.md"',
      'review = "sometimes"',
      'high_stakes = [":(top)x", "a/../b", ""]',
      'high_stakes = ["/abs"]',
      "diff_budget = 0",
      'diff_budget = "400"',
      "review_budget = -5",
      'required_ci = ["ci.yml"]',
      'required_ci = [".github/workflows/a.yml", ".github/workflows/a.yml"]',
      'shep_may_run = ["deploy"]',
      'shep_may_run = ["cleanup", "cleanup"]',
      'production_scripts = ["../up.sh"]',
      "rules = 5",
      "this is not toml",
      "[other]",
      'push = "main"',
      "[bad",
      'push = "main"',
      "",
    ].join("\n"),
  );
  const json = await same(f.repo);
  // A later bad value leaves an earlier good one, and nothing under another table counts.
  expect(json?.policy.push).toBe("ask");
  expect(json?.untrusted).toEqual(["push"]);
});

posixOnly(
  'parity: config.toml\'s [policy."<main>"] overrides without trust, from a worktree whose main is elsewhere',
  async () => {
    f = fixture();
    sh(
      `committed_policy 'push = "main"\\nreview = "always"\\n'
     git worktree add -q -b feature "${f.dir}/repo.feature"`,
      f.repo,
    );
    const worktree = join(f.dir, "repo.feature");
    const config = join(f.home, ".config/bercail/config.toml");
    write(
      config,
      [
        "[git]",
        '"~/elsewhere" = "gh"',
        "",
        `[policy."${f.repo}"]`,
        'push = "branch"',
        'integrate = "pr"',
        'review = "none"',
        "diff_budget = 5000",
        'oops = "x"',
        "not a line",
        "",
        '[policy."/somewhere/else"]',
        'push = "main"',
        "",
        `[desk_secrets."${f.repo}"]`,
        'op_service_account = "~/secrets/repo.op"',
        "",
      ].join("\n"),
    );
    const json = await same(worktree);
    expect([json?.repo, json?.root]).toEqual([f.repo, worktree]);
    expect([json?.policy.push, json?.sources.push, json?.policy.review]).toEqual(["branch", "local", "none"]);
    expect(json?.desk_secret).toEqual({
      file: `${f.home}/secrets/repo.op`,
      problem: `${f.home}/secrets/repo.op does not exist`,
    });
    // The same scope as written with ~, and BERCAIL_CONFIG naming the file.
    const tilde = join(f.dir, "tilde.toml");
    write(tilde, `[policy."~/../repo"]\npush = "branch"\n[policy."~/../repo"]\nrelease = "x"\n`);
    vi.stubEnv("BERCAIL_CONFIG", tilde);
    expect((await same(worktree))?.sources).toMatchObject({ push: "local", release: "local" });
  },
);

posixOnly("parity: Entire's capture setting, from settings.json and settings.local.json", async () => {
  f = fixture();
  const entire = join(f.repo, ".entire");
  const cases: ReadonlyArray<readonly [string | undefined, string | undefined]> = [
    ["{}", undefined],
    ['{"enabled": false}', undefined],
    ['{"enabled": false}', '{"enabled": true}'],
    ['{"enabled": true}', '{"enabled": false}'],
    ['{"enabled": true}', '{"enabled": "yes"}'],
    ["null", undefined],
    ["[]", undefined],
    ["not json", undefined],
    [undefined, '{"enabled": true}'],
  ];
  for (const [own, local] of cases) {
    sh("rm -rf .entire", f.repo);
    if (own !== undefined) {
      write(join(entire, "settings.json"), own);
    }
    if (local !== undefined) {
      write(join(entire, "settings.local.json"), local);
    }
    await same(f.repo);
  }
});

// The guard's rule, key by key: [key, a value that loosens it, one that does not].
const LOOSER: ReadonlyArray<readonly [string, string, string]> = [
  ["push", '"main"', '"ask"'],
  ["push", '"branch"', '"ask"'],
  ["agent_may_release", "true", "false"],
  ["merge_reversible", "true", "false"],
  ["rebase_keeps_pick", "true", "false"],
  ["review", '"none"', '"always"'],
  ["diff_budget", "401", "5"],
  ["review_budget", "1001", "10"],
  ["required_ci", '[".github/workflows/ci.yml"]', "[]"],
  ["shep_may_run", '["trail merge"]', "[]"],
];
// Keys no value of which loosens the guard: they apply untrusted.
const NEVER_LOOSER: ReadonlyArray<readonly [string, string]> = [
  ["integrate", '"direct"'],
  ["pr_draft", "true"],
  ["release", '"tag it"'],
  ["rules", '"be kind"'],
  ["pr_template", '"docs/pr.md"'],
  ["provenance", '"none"'],
  ["high_stakes", '["lib/"]'],
  ["production_scripts", '["bin/deploy"]'],
];

posixOnly(
  "guard: an untrusted file's looser value falls back to the default and is listed; a tighter one applies",
  async () => {
    f = fixture();
    const policy = join(f.repo, ".bercail/policy.toml");
    const read = async (key: string, value: string) => {
      write(policy, `${key} = ${value}\n`);
      return (await same(f?.repo ?? "")) as PolicyJson;
    };
    for (const [key, loose, tight] of LOOSER) {
      const loosened = await read(key, loose);
      expect([loosened.policy[key], loosened.untrusted], `${key} = ${loose}, untrusted`).toEqual([
        DEFAULTS.get(key),
        [key],
      ]);
      expect(loosened.sources[key]).toMatch(/^default: the repo says .*, not trusted$/);
      const tightened = await read(key, tight);
      expect([tightened.sources[key], tightened.untrusted], `${key} = ${tight}, untrusted`).toEqual(["repo", []]);
    }
    for (const [key, value] of NEVER_LOOSER) {
      const applied = await read(key, value);
      expect([applied.sources[key], applied.untrusted], `${key} = ${value}, untrusted`).toEqual(["repo", []]);
    }
    // Every key of POLICY_DEFAULTS is in one table or the other.
    expect(new Set([...LOOSER.map(([k]) => k), ...NEVER_LOOSER.map(([k]) => k)])).toEqual(
      new Set(Object.keys(POLICY_DEFAULTS)),
    );
    // Trusted, each looser value applies.
    for (const [key, loose] of LOOSER) {
      write(policy, `${key} = ${loose}\n`);
      sh(`trust "$(pwd -P)" .bercail/policy.toml`, f.repo);
      const trusted = await same(f.repo);
      expect([trusted?.sources[key], trusted?.untrusted], `${key} = ${loose}, trusted`).toEqual(["repo", []]);
    }
  },
);

it("guard: looser names exactly the keys and values that loosen the guard", () => {
  for (const [key, loose, tight] of LOOSER) {
    expect(looser(key, JSON.parse(loose)), `${key} = ${loose}`).toBe(true);
    expect(looser(key, JSON.parse(tight)), `${key} = ${tight}`).toBe(false);
  }
  for (const [key, value] of NEVER_LOOSER) {
    expect(looser(key, JSON.parse(value)), `${key} = ${value}`).toBe(false);
  }
});
