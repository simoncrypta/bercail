// src/describe.ts against lib/describe.sh (tests/describe_parity_fixture.ts): the body's
// sections, the policy file's own edits, worktrees and desk records, JSON read as jq
// reads it, sizes past bash's limits, locales, and stamp's refusals.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import { descState } from "../src/describe.ts";
import type { Fixture } from "./parity_harness.ts";
import { bashDescribe, compiledDescribe, native, sh } from "./parity_harness.ts";
import { compare, fixture, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

posixOnly(
  "parity: the body's sections, label lines, comments, provenance, length, beads ids and the title's quotes",
  async () => {
    f = fixture();
    sh("mkdir -p .beads .github", f.repo);
    writeFileSync(
      join(f.dir, "bin/bd"),
      '#!/usr/bin/env bash\n[[ "$*" == "list --all --json --limit 0" ]] && echo \'[{"id": "repo-tj2"}, {"id": "repo-abc"}, {"x": 1}]\'\n',
      { mode: 0o755 },
    );
    sh(
      "printf '# Summary\\n\\nLoom:\\nTicket:\\n\\n## How to test\\n\\n# Notes\\n' >.github/pull_request_template.md && git add -A && git commit -qm t && change && evidence",
      f.repo,
    );
    const bodies = [
      "# summary\n\nLoom:\n\n## How to test\n\nran it\n\n# Notes\n\n<!-- x -->\n",
      "# Notes\n\nn\n\n# Summary\n\ns\nloom: link\n\n### Deep\n\n## How to test\n",
      "Plain body, as repo-tj2 asks; repo-desk is no id.\n\nWritten with bercail; reviewed by me\n",
      `${Array.from({ length: 45 }, (_, i) => `line ${i}`).join("\n")}\n`,
      "# Summary\r\n\r\nLoom: x\r\n# Notes\r\n\r\n",
      "",
    ];
    const titles = [
      "repo-abc: add",
      '"quoted: \\"inner\\""',
      "'it''s'",
      '"two\\nlines"',
      '"\'"',
      `${"é".repeat(72)}`,
      `${"é".repeat(73)}`,
      '"bad \\x escape"',
    ];
    // Each body and each title at least once, two by two.
    for (let i = 0; i < Math.max(bodies.length, titles.length); i++) {
      mkdirSync(join(f.repo, ".bercail"), { recursive: true });
      writeFileSync(
        join(f.repo, ".bercail/description.md"),
        `---\ntitle: ${titles[i % titles.length]}\n---\n${bodies[i % bodies.length]}`,
      );
      await compare(f.repo);
    }
  },
  120_000,
);

// A stamped change, then the policy file written, excluded and staged.
const stamped = "change; evidence; plain_body | description 'file: add'; stamp";
const policyEdits = [
  "printf 'high_stakes = []\\n' >.bercail/policy.toml",
  "printf '.bercail/policy.toml\\n' >>.git/info/exclude",
  "git add -f .bercail/policy.toml",
];

posixOnly("parity: the policy file's own edits, written, excluded and staged", async () => {
  f = fixture();
  sh(stamped, f.repo);
  for (const edit of policyEdits) {
    sh(edit, f.repo);
    await compare(f.repo);
  }
});

posixOnly("parity: runtime files staged, and changes outside the index", async () => {
  f = fixture();
  for (const step of [stamped, ...policyEdits]) {
    sh(step, f.repo);
  }
  sh("git add -f .bercail/description.md && printf 'x\\n' >>file.txt && printf 'u\\n' >new.txt", f.repo);
  await compare(f.repo);
  sh("git add new.txt && chmod +x new.txt", f.repo);
  await compare(f.repo);
});

// A described change in a worktree of repo, a local override keyed to
// ~/../repo, and three desk records: two for the worktree, one elsewhere.
const worktreeWithRecords = () => {
  sh(`git worktree add -q -b feature "${f.dir}/repo.feature"`, f.repo);
  const worktree = join(f.dir, "repo.feature");
  mkdirSync(join(f.home, ".config/bercail"), { recursive: true });
  writeFileSync(
    join(f.home, ".config/bercail/config.toml"),
    `[policy."~/../repo"]\nreview = "always"\nintegrate = "direct"\n`,
  );
  sh("change; evidence; plain_body | description 'file: add'", worktree);
  const sessions = join(f.home, ".local/state/bercail/desk-sessions");
  mkdirSync(sessions, { recursive: true });
  const record = (name: string, value: unknown, age: number) => {
    writeFileSync(join(sessions, name), JSON.stringify(value));
    const at = new Date(Date.now() - age * 1000);
    utimesSync(join(sessions, name), at, at);
  };
  record("t1.json", { cwd: worktree, harness: "pi", args: ["--model", "old/model-1:low"] }, 3600);
  record("t2.json", { cwd: worktree, harness: "pi", args: ["--model", "claude-bridge/claude-opus-5-5:high"] }, 60);
  record("t3.json", { cwd: "/elsewhere", harness: "pi", args: ["--model", "other/model"] }, 1);
  return { worktree, record };
};

posixOnly("parity: a worktree whose main is elsewhere, a local override, and the desk record stamp names", async () => {
  f = fixture();
  const { worktree, record } = worktreeWithRecords();
  await compare(worktree);
  for (const value of [
    { cwd: worktree, harness: "codex" },
    { cwd: worktree, args: ["--model"] },
  ]) {
    record("t0.json", value, 0);
    await compare(worktree);
  }
});

posixOnly("parity: the newest desk record malformed, in a worktree whose main is elsewhere", async () => {
  f = fixture();
  const { worktree, record } = worktreeWithRecords();
  for (const value of [
    { cwd: worktree, harness: 7, args: "--model x" },
    { cwd: worktree, harness: "pi", args: "plain" },
    { cwd: worktree, harness: { a: 1 } },
  ]) {
    record("t0.json", value, 0);
    await compare(worktree);
  }
});

posixOnly("parity: a double-quoted title with a surrogate escape reads as jq reads it", async () => {
  f = fixture();
  // A high one with no low one after it: jq refuses, and the quoted text is the title.
  // A lone low one: jq reads U+FFFD. A pair: one character.
  for (const title of [String.raw`"subject \ud800"`, String.raw`"subject \udc00"`, String.raw`"subject 😀"`]) {
    sh(`change; evidence; plain_body | description '${title}'; stamp`, f.repo);
    await compare(f.repo);
  }
  const state = await native(descState(f.repo));
  expect("state" in state ? state.state.title : state).toBe("subject 😀");
});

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
    const body = await compiledDescribe("body", f.repo);
    expect(body.status, what).toBe(what.startsWith("a lone high escape") || what.startsWith("a malformed") ? 1 : 0);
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
  },
);

posixOnly("parity: a 12 MB string in validate.json, plain or with an escape, still lets commit print", async () => {
  f = fixture();
  sh("change; evidence; plain_body | description 'subject'; stamp", f.repo);
  const evidence = join(f.repo, ".bercail/validate.json");
  const good = readFileSync(evidence, "utf8");
  for (const [what, value] of [
    ["plain", "a".repeat(12_000_000)],
    ["with an escape", `${"a".repeat(12_000_000)}\\u00e9`],
  ] as const) {
    writeFileSync(evidence, good.replace(/}\s*$/, `,"unused":"${value}"}\n`));
    const byBash = bashDescribe(f.repo, "commit", f.repo);
    expect(byBash.status, `bash, ${what}`).toBe(0);
    expect(await compiledDescribe("commit", f.repo), what).toEqual(byBash);
  }
  // Conventional Commits and the plain title: both refuse, and print nothing.
  sh(`printf '{"commitlint":{}}\n' >package.json`, f.repo);
  const byBash = bashDescribe(f.repo, "commit", f.repo);
  const byPort = await compiledDescribe("commit", f.repo);
  expect([byPort.status, byPort.stdout], "refused").toEqual([1, ""]);
  expect(byPort).toEqual(byBash);
});

posixOnly("parity: a long beads list is no argument", async () => {
  f = fixture();
  sh("change; evidence; plain_body | description 'file: add a line'; stamp", f.repo);
  // 9,000 beads ids, none in the body: past bash's old argument limit.
  mkdirSync(join(f.repo, ".beads"));
  writeFileSync(join(f.dir, "bin/bd"), `#!/bin/sh\nseq -f 'repo-task-%05g' 0 8999 | jq -Rn '[inputs | {id: .}]'\n`, {
    mode: 0o755,
  });
  await compare(f.repo);
  expect((await compiledDescribe("body", f.repo)).status, "a long beads list").toBe(0);
});

posixOnly("parity: a body past 128 KiB is checked and printed whole", async () => {
  f = fixture();
  sh(
    "change; evidence; { plain_body; printf '%132000s\\n' '' | tr ' ' a; } | description 'file: add a line'; stamp",
    f.repo,
  );
  await compare(f.repo);
  const body = await compiledDescribe("body", f.repo);
  expect(body.status).toBe(0);
  expect(body.stdout).toContain(`\n${"a".repeat(132_000)}\n`);
});

posixOnly("parity: a high_stakes glob holding a line break is two pathspecs, as bash read them", async () => {
  f = fixture();
  sh(
    String.raw`committed_policy 'high_stakes = ["api/**\\nsecret.txt"]\n'
      printf 'x\n' >secret.txt; git add secret.txt; evidence; plain_body | description 'secret: add'; stamp`,
    f.repo,
  );
  await compare(f.repo);
  const state = await native(descState(f.repo));
  expect("state" in state ? [state.state.change.stakes, state.state.change.review] : state).toEqual([
    "high",
    "required",
  ]);
});

posixOnly("parity: a staged name that is U+FEFF, or starts with it, is high stakes under that very name", async () => {
  f = fixture();
  sh(`git config core.quotePath false; committed_policy 'integrate = "direct"\\nhigh_stakes = ["**"]\\n'`, f.repo);
  for (const name of ["\uFEFF", "\uFEFFfile"]) {
    // The only staged path.
    vi.stubEnv("NAME", name);
    sh(
      `git reset -q; printf 'hi\\n' >"$NAME"; git add -- "$NAME"; evidence; plain_body | description 'x: add'; stamp`,
      f.repo,
    );
    await compare(f.repo);
    const state = await native(descState(f.repo));
    expect(
      "state" in state ? [state.state.change.high_stakes, state.state.change.review] : state,
      JSON.stringify(name),
    ).toEqual([[name], "required"]);
  }
});

posixOnly("parity: a high_stakes line is trimmed of jq's white space, not JavaScript's", async () => {
  // U+0085 is white space to jq, not to JavaScript; U+FEFF the other way round.
  f = fixture();
  for (const [pad, stakes] of [
    [String.raw`\xc2\x85`, "high"],
    [String.raw`\xef\xbb\xbf`, "low"],
  ] as const) {
    sh(
      String.raw`git reset -q; committed_policy 'high_stakes = """\n${pad}file.txt${pad}\n"""\n'
        change; evidence; plain_body | description 'file: add'; stamp`,
      f.repo,
    );
    await compare(f.repo);
    const state = await native(descState(f.repo));
    expect("state" in state ? state.state.change.stakes : state, pad).toBe(stakes);
  }
});

posixOnly("parity: a pr_template whose value ends in a line break names the file without it", async () => {
  f = fixture();
  sh(
    String.raw`printf '# Summary\n' >tpl.md; git add tpl.md; git commit -qm tpl
      committed_policy 'pr_template = """\ntpl.md\n"""\n'
      change; evidence; printf '# Summary\n\nAdds a line.\n' | description 'file: add'; stamp`,
    f.repo,
  );
  await compare(f.repo);
  expect(await compiledDescribe("check", "--json", f.repo)).toMatchObject({ status: 0 });
});

posixOnly("parity: stamp names the model of the desk record written last, to the nanosecond", async () => {
  f = fixture();
  const sessions = join(f.home, ".local/state/bercail/desk-sessions");
  mkdirSync(sessions, { recursive: true });
  const repo = sh("pwd -P", f.repo).trim();
  writeFileSync(join(sessions, "t1.json"), JSON.stringify({ cwd: repo, harness: "pi", args: ["--model", "a/old"] }));
  writeFileSync(join(sessions, "t2.json"), JSON.stringify({ cwd: repo, harness: "pi", args: ["--model", "a/new"] }));
  // 300 microseconds apart, within one millisecond.
  sh(
    `touch -d @1234567890.123100000 "${sessions}/t1.json"; touch -d @1234567890.123400000 "${sessions}/t2.json"`,
    f.repo,
  );
  sh("change; evidence; plain_body | description 'file: add'", f.repo);
  await compare(f.repo);
  sh("stamp", f.repo);
  expect(readFileSync(join(f.repo, ".bercail/description.md"), "utf8")).toContain("agent: Pi, new\n");
});

posixOnly("parity: a template's label line is measured in characters, as jq measures it", async () => {
  f = fixture();
  sh(
    String.raw`printf '# Summary\n\nScreenshots of the desktop and mobile 🖥📱:\n' >PULL_REQUEST_TEMPLATE.md
      git add PULL_REQUEST_TEMPLATE.md; git commit -qm tpl
      change; evidence
      printf '# Summary\n\nAdds a line.\n\nScreenshots of the desktop and mobile 🖥📱:\n' | description 'file: add'; stamp`,
    f.repo,
  );
  await compare(f.repo);
  const state = await native(descState(f.repo));
  expect("state" in state ? state.state.fails : state).toEqual([
    'the line "Screenshots of the desktop and mobile 🖥📱:" is empty: fill it or remove it',
  ]);
});

// A UTF-8 locale this environment loads, where [a-z] may take é: none on a
// host without one. Listed is not enough: locale -a names one LOCPATH hides.
const utf8Locale = () =>
  ["en_US.utf8", "C.utf8", "C.UTF-8"].find((name) => {
    const ran = spawnSync("locale", ["charmap"], { encoding: "utf8", env: { ...process.env, LC_ALL: name } });
    return ran.status === 0 && ran.stdout === "UTF-8\n" && ran.stderr === "";
  });

posixOnly("parity: a Conventional Commits type is ASCII letters, in the C locale and a UTF-8 one", async () => {
  f = fixture();
  const utf8 = utf8Locale();
  for (const locale of ["C", ...(utf8 === undefined ? [] : [utf8])]) {
    vi.stubEnv("LC_ALL", locale);
    for (const title of ["révision: corriger le libellé", "fix: corriger le libellé"]) {
      sh(`printf '{}' >.commitlintrc.json; change; evidence; plain_body | description '${title}'; stamp`, f.repo);
      await compare(f.repo);
      const state = await native(descState(f.repo));
      expect("state" in state ? state.state.fails.length : state, `${locale}: ${title}`).toBe(
        title.startsWith("fix") ? 0 : 1,
      );
    }
  }
});

posixOnly("parity: only .bercail/policy.toml itself may be staged under .bercail", async () => {
  f = fixture();
  sh(
    "mkdir -p .bercail; printf 'x\\n' >.bercail/policy-toml; git add -f .bercail/policy-toml; change; evidence; plain_body | description 'file: add'; stamp",
    f.repo,
  );
  await compare(f.repo);
  const state = await native(descState(f.repo));
  expect("state" in state ? state.state.fails : state).toEqual([
    ".bercail/ runtime files are staged: git rm --cached them; only .bercail/policy.toml is versioned",
  ]);
});

posixOnly("parity: a policy trusted by bercail policy trust in a folder whose name holds a backslash", async () => {
  f = fixture();
  const repo = join(f.dir, "team\\repo");
  mkdirSync(repo);
  sh("git init -q && printf 'base\\n' >file.txt && git add file.txt && git commit -qm base", repo);
  sh(
    String.raw`committed_policy 'high_stakes = ["file.txt"]\nreview = "none"\n'
      "$ROOT/bin/bercail" policy trust . >/dev/null
      change; evidence; plain_body | description 'file: add'; stamp`,
    repo,
  );
  await compare(repo);
  const state = await native(descState(repo));
  // Trusted, review = "none" applies: the high-stakes change needs no review.
  expect("state" in state ? [state.state.change.stakes, state.state.change.review] : state).toEqual([
    "high",
    "optional",
  ]);
});

posixOnly("parity: a local override keyed through a link and .. names the checkout bash's cd names", async () => {
  f = fixture();
  const left = join(f.dir, "left");
  const right = join(f.dir, "right");
  for (const side of [left, right]) {
    mkdirSync(join(side, "repo"), { recursive: true });
    sh("git init -q && printf 'base\\n' >file.txt && git add file.txt && git commit -qm base", join(side, "repo"));
  }
  mkdirSync(join(right, "marker"));
  sh(`ln -s "${right}/marker" "${left}/shortcut"`, f.dir);
  mkdirSync(join(f.home, ".config/bercail"), { recursive: true });
  writeFileSync(
    join(f.home, ".config/bercail/config.toml"),
    `[policy."${left}/shortcut/../repo"]\nintegrate = "direct"\n`,
  );
  const styles: Array<unknown> = [];
  for (const side of [left, right]) {
    const repo = join(side, "repo");
    sh("change; evidence; plain_body | description 'file: add'", repo);
    await compare(repo);
    const state = await native(descState(repo));
    styles.push("state" in state ? state.state.style : state);
  }
  // cd drops shortcut/.. before it follows the link: the override is left/repo's alone.
  expect(styles).toEqual(["commit", "pr"]);
});

posixOnly("parity: a title's length is its characters in any locale", async () => {
  f = fixture();
  vi.stubEnv("LC_ALL", "C");
  for (const n of [40, 72, 73]) {
    sh(`change ${n}; evidence; plain_body | description "$(printf 'é%.0s' $(seq ${n}))"; stamp`, f.repo);
    await compare(f.repo);
  }
  const state = await native(descState(f.repo));
  expect("state" in state ? state.state.fails : state).toEqual([
    "the title is 73 characters; 72 at most (it is the commit subject)",
  ]);
});

posixOnly(
  "stamp: a git that names info/exclude and then dies of SIGTERM writes nowhere, as set -e stopped bash",
  async () => {
    f = fixture();
    sh("change; evidence; plain_body | description 'file: add'", f.repo);
    sh("printf '# default\\n' >.git/info/exclude; printf 'sentinel\\n' >.git/info/excl", f.repo);
    // The path cut short, as a git killed mid-write might leave it, and the whole one.
    for (const cut of ["| head -c -4", ""]) {
      writeFileSync(
        join(f.dir, "bin/git"),
        `#!/usr/bin/env bash\nif [[ "$*" == *'--git-path info/exclude'* ]]; then /usr/bin/git "$@" ${cut}; kill -TERM "$$"; fi\nexec /usr/bin/git "$@"\n`,
        { mode: 0o755 },
      );
      const before = readFileSync(join(f.repo, ".bercail/description.md"), "latin1");
      const byBash = bashDescribe(f.repo, "stamp", f.repo);
      const byPort = await compiledDescribe("stamp", f.repo);
      expect([byPort.status, byPort.stdout], cut).toEqual([byBash.status, ""]);
      expect(byPort.status, cut).toBe(143);
      expect(readFileSync(join(f.repo, ".git/info/excl"), "utf8"), cut).toBe("sentinel\n");
      expect(readFileSync(join(f.repo, ".git/info/exclude"), "utf8"), cut).toBe("# default\n");
      expect(readFileSync(join(f.repo, ".bercail/description.md"), "latin1"), cut).toBe(before);
    }
  },
);

posixOnly("stamp: an info/exclude it cannot write stops it before it writes", async () => {
  f = fixture();
  sh("change; evidence; plain_body | description 'file: add'", f.repo);
  const exclude = sh("git rev-parse --path-format=absolute --git-path info/exclude", f.repo).trim();
  sh(`: >"${exclude}"; chmod 444 "${exclude}"`, f.repo);
  const before = readFileSync(join(f.repo, ".bercail/description.md"), "latin1");
  const byBash = bashDescribe(f.repo, "stamp", f.repo);
  expect([byBash.status, byBash.stdout, readFileSync(join(f.repo, ".bercail/description.md"), "latin1")]).toEqual([
    1,
    "",
    before,
  ]);
  const byPort = await compiledDescribe("stamp", f.repo);
  expect([byPort.status, byPort.stdout]).toEqual([1, ""]);
  expect(byPort.stderr).toMatch(new RegExp(`^bercail describe: cannot write ${exclude}: Permission`));
  expect(readFileSync(join(f.repo, ".bercail/description.md"), "latin1")).toBe(before);
});

posixOnly("parity: stamp's refusals and the index it cannot read", async () => {
  f = fixture();
  await compare(f.repo);
  sh("change; printf 'body\\n' | description ''", f.repo);
  await compare(f.repo);
  sh("plain_body | description 'file: add'", f.repo);
  await compare(f.repo);
  sh("evidence; chmod 000 .git/index", f.repo);
  if (process.getuid?.() !== 0) {
    await compare(f.repo, [], false);
  }
  sh("chmod 600 .git/index", f.repo);
});
