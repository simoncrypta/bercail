import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "@effect/vitest";
import type { PolicyJson } from "../src/policy.ts";
import { looser, policyJson } from "../src/policy.ts";
import type { Fixture } from "./parity_harness.ts";
import { cleanup, fixture, native, sh } from "./parity_harness.ts";

const posixOnly = it.skipIf(process.platform === "win32");

let f: Fixture | undefined;
afterEach(() => {
  if (f) {
    cleanup(f);
  }
  f = undefined;
});

const UNSET = {
  push: "ask",
  integrate: "",
  pr_draft: false,
  release: "",
  agent_may_release: false,
  merge_reversible: false,
  rebase_keeps_pick: false,
  rules: "",
  pr_template: "",
  provenance: "line",
  review: "by-stakes",
  high_stakes: [],
  diff_budget: 400,
  review_budget: 1000,
  required_ci: [],
  shep_may_run: [],
  production_scripts: [],
};
const KEYS = Object.keys(UNSET);
const from = (source: string) => Object.fromEntries(KEYS.map((key) => [key, source]));

const effective = async (dir: string, warnings: ReadonlyArray<string> = []): Promise<PolicyJson> => {
  const got = await native(policyJson(dir));
  if ("error" in got) {
    throw new Error(got.error);
  }
  expect(got.warnings).toEqual(warnings);
  return got.json;
};

const write = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

posixOnly("no policy file is the defaults", async () => {
  f = fixture();
  const json = await effective(f.repo);
  expect([json.policy, json.sources]).toEqual([UNSET, from("default")]);
  expect([json.repo, json.root]).toEqual([f.repo, f.repo]);
  expect(json).toMatchObject({ file: "", sha256: "", trusted: false, entire: false, desk_secret: null, untrusted: [] });
});

posixOnly("a trusted file applies whole; untrusted, its looser values fall back and are listed", async () => {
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
  const tighter = {
    integrate: "direct",
    pr_draft: true,
    release: 'Bump "VERSION", then tag v*.',
    rules: "Use gh, never gt.\nSimon merges.",
    pr_template: "docs/pr.md",
    provenance: "trailer",
    high_stakes: ["lib/", "install.sh"],
    production_scripts: ["bin/deploy"],
  };
  const untrusted = await effective(f.repo);
  expect(untrusted.trusted).toBe(false);
  expect(untrusted.policy).toEqual({ ...UNSET, ...tighter });
  expect(untrusted.untrusted).toEqual([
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
  const trusted = await effective(f.repo);
  expect([trusted.trusted, trusted.untrusted, trusted.file]).toEqual([true, [], policy]);
  expect(trusted.sources).toEqual(from("repo"));
  expect(trusted.policy).toEqual({
    ...tighter,
    push: "main",
    agent_may_release: true,
    merge_reversible: true,
    rebase_keeps_pick: true,
    review: "none",
    diff_budget: 900,
    review_budget: 2000,
    required_ci: [".github/workflows/ci.yml"],
    shep_may_run: ["cleanup", "land ref delete", "trail link"],
  });
  // An edit goes back to asking.
  writeFileSync(policy, 'push = "branch"\n');
  expect((await effective(f.repo)).untrusted).toEqual(["push"]);
});

posixOnly("a trust file a hand edit left with a BOM still trusts, as jq reads it", async () => {
  f = fixture();
  write(join(f.repo, ".bercail/policy.toml"), "push = 'main'\n");
  sh(
    `trust "$(pwd -P)" .bercail/policy.toml && t="$XDG_STATE_HOME/bercail/policy-trust.json" && { printf '\\xef\\xbb\\xbf'; cat "$t"; } >"$t.new" && mv "$t.new" "$t"`,
    f.repo,
  );
  const json = await effective(f.repo);
  expect(json.sha256).toBe("86546a5d4e9d310fddff0d1d3e6ca855d8798a3a334932e9923f418eb974b80b");
  expect([json.trusted, json.untrusted, json.policy.push]).toEqual([true, [], "main"]);
});

posixOnly("each bad value, unknown key, raw value and unreadable line warns and is left out", async () => {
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
      'push = "branch"',
      "[bad",
      'push = "branch"',
      "",
    ].join("\n"),
  );
  const policy = join(f.repo, ".bercail/policy.toml");
  const bad = (row: string) => `bercail policy: ${policy}: ${row} is not allowed, ignored`;
  const json = await effective(f.repo, [
    `bercail policy: ${policy} line 23: not a key = value line`,
    `bercail policy: ${policy} line 26: malformed table`,
    `bercail policy: ${policy} line 5: integrate = maybe: use a quoted string, true, or false`,
    bad('push = "always"'),
    bad('push = "nope"'),
    `bercail policy: ${policy}: unknown key merge, ignored`,
    bad("pr_draft = 1"),
    bad("release = true"),
    bad('provenance = "always"'),
    bad('pr_template = "../elsewhere.md"'),
    bad('pr_template = "/etc/x.md"'),
    bad('review = "sometimes"'),
    bad('high_stakes = [":(top)x","a/../b",""]'),
    bad('high_stakes = ["/abs"]'),
    bad("diff_budget = 0"),
    bad('diff_budget = "400"'),
    bad("review_budget = -5"),
    bad('required_ci = ["ci.yml"]'),
    bad('required_ci = [".github/workflows/a.yml",".github/workflows/a.yml"]'),
    bad('shep_may_run = ["deploy"]'),
    bad('shep_may_run = ["cleanup","cleanup"]'),
    bad('production_scripts = ["../up.sh"]'),
    bad("rules = 5"),
  ]);
  // A later bad value leaves an earlier good one, and nothing under another table counts.
  expect([json.policy, json.untrusted]).toEqual([UNSET, ["push"]]);
  expect(json.sources).toEqual({ ...from("default"), push: "default: the repo says main, not trusted" });
});

posixOnly(
  'config.toml\'s [policy."<main>"] overrides without trust, from a worktree whose main is elsewhere',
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
    const table = `${config} [policy."${f.repo}"]`;
    const json = await effective(worktree, [
      `bercail policy: ${table} line 10: not a key = value line`,
      `bercail policy: ${table}: unknown key oops, ignored`,
    ]);
    expect([json.repo, json.root, json.untrusted]).toEqual([f.repo, worktree, []]);
    expect(json.policy).toEqual({ ...UNSET, push: "branch", integrate: "pr", review: "none", diff_budget: 5000 });
    expect(json.sources).toMatchObject({ push: "local", integrate: "local", review: "local", diff_budget: "local" });
    expect(json.desk_secret).toEqual({
      file: `${f.home}/secrets/repo.op`,
      problem: `${f.home}/secrets/repo.op does not exist`,
    });
    // Two tables for it, one written with ~, and BERCAIL_CONFIG naming the file.
    const tilde = join(f.dir, "tilde.toml");
    write(tilde, `[policy."~/../repo"]\npush = "branch"\n[policy."${f.repo}"]\nrelease = "x"\n`);
    vi.stubEnv("BERCAIL_CONFIG", tilde);
    expect((await effective(worktree)).sources).toMatchObject({ push: "local", release: "local", review: "repo" });
  },
);

posixOnly.each([
  ['{"global_enable":true}', true],
  ['{"global_enable":false}', false],
  ["{}", false],
  ['{"global_enable":false,"repos":{"gh/acme/app":{"enabled":true}}}', true],
  ['{"global_enable":false,"repos":{"gh/acme/app":{"enabled":false}}}', false],
  ["not json", true],
] as const)("Entire user settings %s without repo settings: the guard sees capture as %s", async (settings, on) => {
  f = fixture();
  vi.stubEnv("XDG_CONFIG_HOME", join(f.home, "other-config"));
  write(join(f.home, ".config/entire/settings.json"), settings);
  expect((await effective(f.repo)).entire).toBe(on);
});

posixOnly.each([
  [true, false, true],
  [false, true, true],
  [false, false, false],
])("Entire global enable %s in HOME, %s in ENTIRE_CONFIG_DIR: the guard sees capture as %s", async (own, moved, on) => {
  f = fixture();
  const dir = join(f.home, "entire-config");
  vi.stubEnv("ENTIRE_CONFIG_DIR", dir);
  write(join(f.home, ".config/entire/settings.json"), JSON.stringify({ global_enable: own }));
  write(join(dir, "settings.json"), JSON.stringify({ global_enable: moved }));
  expect((await effective(f.repo)).entire).toBe(on);
});

posixOnly("the guard assumes capture when ENTIRE_CONFIG_DIR is relative, which Entire cannot read", async () => {
  f = fixture();
  vi.stubEnv("ENTIRE_CONFIG_DIR", "entire-config");
  expect((await effective(f.repo)).entire).toBe(true);
});

posixOnly("the guard assumes capture when Entire's user settings cannot be read as a file", async () => {
  f = fixture();
  mkdirSync(join(f.home, ".config/entire/settings.json"), { recursive: true });
  expect((await effective(f.repo)).entire).toBe(true);
});

posixOnly("Entire's capture setting, from settings.json and settings.local.json", async () => {
  f = fixture();
  const entire = join(f.repo, ".entire");
  const cases: ReadonlyArray<readonly [string | undefined, string | undefined, boolean]> = [
    ["{}", undefined, true],
    ['{"enabled": false}', undefined, false],
    ['{"enabled": false}', '{"enabled": true}', true],
    ['{"enabled": true}', '{"enabled": false}', false],
    ['{"enabled": true}', '{"enabled": "yes"}', true],
    ["null", undefined, true],
    ["[]", undefined, false],
    ["not json", undefined, false],
    [undefined, '{"enabled": true}', true],
    [undefined, '{"enabled": false}', false],
    [undefined, "{}", false],
    [undefined, "not json", false],
  ];
  for (const [own, local, on] of cases) {
    sh("rm -rf .entire", f.repo);
    if (own !== undefined) {
      write(join(entire, "settings.json"), own);
    }
    if (local !== undefined) {
      write(join(entire, "settings.local.json"), local);
    }
    expect((await effective(f.repo)).entire, `settings.json ${own}, settings.local.json ${local}`).toBe(on);
  }
  // A pipe is never read. The writer lets a read that happens end.
  sh("rm -rf .entire && mkdir .entire && mkfifo .entire/settings.json", f.repo);
  const writer = spawn("sh", ["-c", "printf '{}' >.entire/settings.json"], { cwd: f.repo });
  try {
    expect((await effective(f.repo)).entire, "settings.json a pipe").toBe(false);
  } finally {
    writer.kill();
  }
  write(join(entire, "settings.local.json"), '{"enabled":false}');
  write(join(f.repo, ".git/index"), "broken");
  expect((await effective(f.repo)).entire, "unreadable index").toBe(true);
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
    const { repo } = f;
    const policy = join(repo, ".bercail/policy.toml");
    const read = async (key: string, value: string) => {
      write(policy, `${key} = ${value}\n`);
      return effective(repo);
    };
    for (const [key, loose, tight] of LOOSER) {
      const loosened = await read(key, loose);
      expect([loosened.policy, loosened.untrusted], `${key} = ${loose}, untrusted`).toEqual([UNSET, [key]]);
      expect(loosened.sources[key]).toBe(`default: the repo says ${loose.replaceAll(/^"|"$/g, "")}, not trusted`);
      const tightened = await read(key, tight);
      expect(tightened.policy[key]).toEqual(JSON.parse(tight));
      expect([tightened.sources[key], tightened.untrusted], `${key} = ${tight}, untrusted`).toEqual(["repo", []]);
    }
    for (const [key, value] of NEVER_LOOSER) {
      const applied = await read(key, value);
      expect(applied.policy[key]).toEqual(JSON.parse(value));
      expect([applied.sources[key], applied.untrusted], `${key} = ${value}, untrusted`).toEqual(["repo", []]);
    }
    // Every key is in one table or the other.
    expect(new Set([...LOOSER.map(([k]) => k), ...NEVER_LOOSER.map(([k]) => k)])).toEqual(new Set(KEYS));
    // Trusted, each looser value applies.
    for (const [key, loose] of LOOSER) {
      write(policy, `${key} = ${loose}\n`);
      sh(`trust "$(pwd -P)" .bercail/policy.toml`, f.repo);
      const trusted = await effective(f.repo);
      expect(trusted.policy[key]).toEqual(JSON.parse(loose));
      expect([trusted.sources[key], trusted.untrusted], `${key} = ${loose}, trusted`).toEqual(["repo", []]);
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
