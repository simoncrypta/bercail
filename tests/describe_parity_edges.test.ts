import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "@effect/vitest";
import { descState } from "../src/describe.ts";
import type { Fixture } from "./parity_harness.ts";
import { compiledDescribe, native, sh } from "./parity_harness.ts";
import { checked, expectChange, expectTemplate, fixture, policyEdit, posixOnly } from "./describe_parity_fixture.ts";

let f: Fixture;

posixOnly("body: print the stamped UTF-8 text without leading or trailing blank lines", async () => {
  f = fixture();
  sh("change; evidence; printf '\\nCafé 🐈\\n\\n' | description 'file: add'; stamp", f.repo);
  expect(await compiledDescribe("body", f.repo)).toEqual({
    status: 0,
    stdout: "Café 🐈\n\nWritten with bercail; not yet reviewed\n",
    stderr: "",
  });
});

const quoted = "the title is in quotes, and the commit subject would keep them: write title: <subject> without them";
const long = "the title is 73 characters; 72 at most (it is the commit subject)";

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
    const missing = (name: string) => `the template section "${name}" is missing`;
    const empty = (name: string) => `the section "${name}" is empty: fill it or write None: <why>`;
    const all = [missing("Summary"), missing("How to test"), missing("Notes")];
    const comment = ['the line "Loom:" is empty: fill it or remove it', "a template comment (<!-- -->) is left in"];
    const order = ["the sections are not in the template order", empty("Deep"), empty("How to test")];
    const ticket = 'the template line "Ticket:" was dropped';
    const dropped = ['the template line "Loom:" was dropped', ticket];
    const id = (key: string) => `${key} is a beads id: state the ask in words; beads ids stay in reports`;
    const provenance = "a provenance line is written by hand: bercail adds it when it prints the description";
    const newline = "the title holds a line break; the commit subject and the forge's title are one line";
    const unstamped = "not stamped: run bercail describe stamp";
    const expected = [
      [titles[0], [unstamped, ...comment, id("repo-abc")], [ticket]],
      ['quoted: "inner"', [unstamped, ...order], [ticket]],
      ["it's", [unstamped, ...all, id("repo-tj2"), provenance], dropped],
      ["two\nlines", [newline, unstamped, ...all], [...dropped, "the body is 45 lines, longer than a screen (40)"]],
      ["'", [unstamped, missing("How to test"), empty("Notes")], [ticket]],
      [titles[5], [unstamped, "the body is empty", ...all], dropped],
      [titles[6], [long, unstamped, ...comment], [ticket]],
      [titles[7], [quoted, unstamped, ...order], [ticket]],
    ];
    await expectChange(f.repo, {});
    await expectTemplate(f.repo, ".github/pull_request_template.md");
    // Each body and each title at least once, two by two.
    for (let i = 0; i < Math.max(bodies.length, titles.length); i++) {
      mkdirSync(join(f.repo, ".bercail"), { recursive: true });
      writeFileSync(
        join(f.repo, ".bercail/description.md"),
        `---\ntitle: ${titles[i % titles.length]}\n---\n${bodies[i % bodies.length]}`,
      );
      const [title, fails, warns] = expected[i];
      expect(await checked(f.repo, 1), titles[i]).toMatchObject({ title, fails, warns });
      expect((await compiledDescribe("stamp", f.repo)).status).toBe(0);
      const written = readFileSync(join(f.repo, ".bercail/description.md"), "utf8");
      expect(written.split("\n")[1]).toBe(`title: ${titles[i % titles.length]}`);
      expect(written.split("\n---\n")[1]).toBe(bodies[i % bodies.length]);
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
  sh(policyEdits[0], f.repo);
  await expectChange(f.repo, policyEdit);
  sh(policyEdits[1], f.repo);
  await expectChange(f.repo, {});
  sh(policyEdits[2], f.repo);
  await expectChange(f.repo, { ...policyEdit, files: 2, lines: 2 });
});

posixOnly("parity: runtime files staged, and changes outside the index", async () => {
  f = fixture();
  for (const step of [stamped, ...policyEdits]) {
    sh(step, f.repo);
  }
  sh("git add -f .bercail/description.md && printf 'x\\n' >>file.txt && printf 'u\\n' >new.txt", f.repo);
  await expectChange(f.repo, { ...policyEdit, files: 3, lines: 12 });
  sh("git add new.txt && chmod +x new.txt", f.repo);
  await expectChange(f.repo, { ...policyEdit, files: 4, lines: 13 });
  expect((await checked(f.repo, 1)).warns).toEqual([
    "changes outside the index are not in the described tree: git add them, or keep them out of the change",
  ]);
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
  sh("change; evidence; printf '\\nCafé 🐈\\n---\\nmore' | description 'file: add'", worktree);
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

posixOnly("stamp: use the main checkout's policy and the worktree's newest matching desk", async () => {
  f = fixture();
  const { worktree, record } = worktreeWithRecords();
  await expectChange(worktree, { review: "required" });
  const file = join(worktree, ".bercail/description.md");
  const exclude = join(f.repo, ".git/info/exclude");
  const before = readFileSync(exclude, "utf8");
  const mode = statSync(exclude).mode;
  const tree = sh("git write-tree", worktree).trim();
  const base = sh("git rev-parse HEAD", worktree).trim();
  const stamp = async (agent: string) => {
    expect(await compiledDescribe("stamp", worktree)).toEqual({
      status: 0,
      stderr: "",
      stdout:
        `stamped .bercail/description.md: commit style, tree ${tree.slice(0, 12)}\n` +
        "the change: 1 line in 1 file, stakes low; the person reviews it before it is committed or merged\n",
    });
    expect(readFileSync(file)).toEqual(
      Buffer.from(
        `---\ntitle: file: add\ntree: ${tree}\nbase: ${base}\nagent: ${agent}\n` +
          "stakes: low\nreview: required\n---\nCafé 🐈\n---\nmore\n",
      ),
    );
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(exclude, "utf8")).toBe(`${before}.bercail/*\n!.bercail/policy.toml\n`);
    expect(statSync(exclude).mode).toBe(mode);
  };
  await stamp("Pi, claude-opus-5-5");
  record("t0.json", { cwd: worktree, harness: "codex" }, 0);
  await stamp("codex");
  record("t0.json", { cwd: worktree, harness: "pi", args: "plain" }, 0);
  await stamp("Pi");
});

posixOnly("stamp: a malformed newest desk record stops the write instead of naming an older desk", async () => {
  f = fixture();
  const { worktree, record } = worktreeWithRecords();
  const file = join(worktree, ".bercail/description.md");
  const before = readFileSync(file);
  for (const value of [
    { cwd: worktree, args: ["--model"] },
    { cwd: worktree, harness: 7, args: "--model x" },
    { cwd: worktree, harness: { a: 1 } },
  ]) {
    record("t0.json", value, 0);
    expect(await compiledDescribe("stamp", worktree)).toEqual({ status: 5, stdout: "", stderr: "" });
    expect(readFileSync(file)).toEqual(before);
  }
});

posixOnly("parity: a double-quoted title with a surrogate escape reads as jq reads it", async () => {
  f = fixture();
  // A high one with no low one after it: jq refuses, and the quoted text is the title.
  // A lone low one: jq reads U+FFFD. A pair: one character.
  const high = String.raw`"subject \ud800"`;
  for (const [title, decoded] of [
    [high, high],
    [String.raw`"subject \udc00"`, "subject \uFFFD"],
    [String.raw`"subject \ud83d\ude00"`, "subject 😀"],
  ]) {
    sh(`change; evidence; plain_body | description '${title}'; stamp`, f.repo);
    const fails = title === high ? [quoted] : [];
    expect(await checked(f.repo, title === high ? 1 : 0)).toMatchObject({ title: decoded, fails });
  }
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
      const error = "this repo uses Conventional Commits (commitlint): the title must read type(scope): subject";
      const fails = title.startsWith("fix") ? [] : [error];
      expect((await checked(f.repo, fails.length ? 1 : 0)).fails, `${locale}: ${title}`).toEqual(fails);
    }
  }
});

posixOnly("parity: only .bercail/policy.toml itself may be staged under .bercail", async () => {
  f = fixture();
  sh(
    "mkdir -p .bercail; printf 'x\\n' >.bercail/policy-toml; git add -f .bercail/policy-toml; change; evidence; plain_body | description 'file: add'; stamp",
    f.repo,
  );
  await expectChange(f.repo, { files: 2, lines: 2 });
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
  await expectChange(repo, { stakes: "high", high_stakes: ["file.txt"] });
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
    expect((await checked(f.repo, n > 72 ? 1 : 0)).fails, String(n)).toEqual(n > 72 ? [long] : []);
  }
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
      expect(await compiledDescribe("stamp", f.repo), cut).toEqual({ status: 143, stdout: "", stderr: "" });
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
  const byPort = await compiledDescribe("stamp", f.repo);
  expect([byPort.status, byPort.stdout]).toEqual([1, ""]);
  expect(byPort.stderr).toMatch(new RegExp(`^bercail describe: cannot write ${exclude}: Permission`));
  expect(readFileSync(join(f.repo, ".bercail/description.md"), "latin1")).toBe(before);
});

posixOnly(
  "stamp: refuse a missing description, title, evidence or unreadable index without rewriting the file",
  async () => {
    f = fixture();
    const file = join(f.repo, ".bercail/description.md");
    const exclude = join(f.repo, ".git/info/exclude");
    const before = readFileSync(exclude, "utf8");
    const description = () => (existsSync(file) ? readFileSync(file) : undefined);
    const refuses = async (error: string, gitError = "") => {
      const original = description();
      expect(await compiledDescribe("stamp", f.repo)).toEqual({
        status: 1,
        stdout: "",
        stderr: `${gitError}bercail describe: ${error}\n`,
      });
      expect(description()).toEqual(original);
    };
    await refuses(`no ${file}: write the description first (the describe skill)`);
    sh("change; printf 'body\\n' | description ''", f.repo);
    await refuses(`${file} has no title: in its frontmatter`);
    expect(readFileSync(exclude, "utf8")).toBe(before);
    sh("plain_body | description 'file: add'", f.repo);
    const tree = sh("git write-tree", f.repo).trim();
    await refuses(
      `${f.repo}/.bercail/validate.json must record the checks for the staged tree ${tree}: {tree, checks: [{kind, command, exit_code, evidence}]}`,
    );
    expect(readFileSync(exclude, "utf8")).toBe(`${before}.bercail/*\n!.bercail/policy.toml\n`);
    if (process.getuid?.() !== 0) {
      sh("evidence; chmod 000 .git/index", f.repo);
      const gitError = sh("git check-ignore -q .bercail/description.md 2>&1 || :", f.repo);
      expect(await compiledDescribe("template", "--json", f.repo)).toEqual({
        status: 128,
        stdout: '{"template":null,"choices":[]}\n',
        stderr: gitError,
      });
      await expectChange(f.repo, { files: 0, lines: 0 }, "", gitError.repeat(2));
      await refuses(`cannot write the index's tree in ${f.repo} (a merge in progress?)`, gitError);
    }
  },
);
