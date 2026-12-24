// bercail describe (src/commands/describe.ts), moved from tests/describe.bats:
// a change's description in .bercail/description.md, checked against the
// staged tree it was stamped for, the repo's PR template, and the standard's
// mechanical rules, then printed for git and the forges. The compiled command
// runs in this process; each case builds its own repo with real git in a temp
// HOME. The steps that are still bash's (policy show, scratch dir) run through
// bin/bercail. DESCRIBE_VIA_BASH=1 runs the same cases against lib/describe.sh's
// cmd_describe instead, as the port was checked. tests/describe.bats keeps a
// smoke of check, stamp and template through bin/bercail, and the documented
// forge commands.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Layer, Runtime, Sink, Stdio } from "effect";
import { TestConsole } from "effect/testing";
import { platformLayer } from "../src/platform/layer.ts";
import { runCli } from "../src/usage.ts";
import { busyOnce } from "./bd_busy.ts";
import { capturedStdio } from "./parity_harness.ts";

const ROOT = join(import.meta.dirname, "..");
// bash, git and jq build the fixtures; none is on the Windows CI job.
const posixOnly = it.skipIf(process.platform === "win32");
const VIA_BASH = process.env.DESCRIBE_VIA_BASH === "1";

// $ before a brace, which the template would take for its own.
const D = "$";
// tests/describe.bats's helpers, for the fixtures.
const PRELUDE = String.raw`
set -euo pipefail
change() { printf '%s\n' "${D}{1:-new}" >>file.txt; git add file.txt; }
evidence() {
  mkdir -p .bercail
  jq -n --arg t "$(git write-tree)" --argjson rc "${D}{1:-0}" \
    '{tree: $t, checks: [{kind: "test", command: "bash tests/run.sh", exit_code: $rc, evidence: "all passed"}]}' >.bercail/validate.json
}
description() { mkdir -p .bercail; { printf -- '---\ntitle: %s\n---\n' "$1"; cat; } >.bercail/description.md; }
plain_body() { printf 'Adds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n'; }
leftlane_template() {
  mkdir -p .github
  printf '# Summary\n\nLoom:\n\n# Changes\n\n# How to test\n\n# Notes for the reviewer\n' >.github/pull_request_template.md
  git add .github && git commit -qm template
}
committed_policy() {
  mkdir -p .bercail
  printf '%b' "$1" >.bercail/policy.toml
  git add -f .bercail/policy.toml && git commit -qm policy
}
bercail() { "$ROOT/bin/bercail" "$@"; }
`;

// What body prints with no desk record and no review: the plain body and the line.
const PLAIN = "Adds a line for readers of file.txt.\n\nValidation: bash tests/run.sh passed.\n";
const NOBODY = "\n\nWritten with bercail; not yet reviewed";

let dir: string;
let repo: string;

// A bash script with the helpers, in CWD: its output, and a failure fails the test.
const sh = (script: string, cwd = repo) => {
  const ran = spawnSync("bash", ["-c", `${PRELUDE}\n${script}`], {
    cwd,
    env: { ...process.env, ROOT },
    encoding: "utf8",
  });
  if (ran.status !== 0) {
    throw new Error(`${script}\nexited ${ran.status}: ${ran.stderr}`);
  }
  return ran.stdout;
};

const gitInit = (at: string) =>
  sh(
    "git init -q && git config user.email test@example.com && git config user.name test && printf 'base\\n' >file.txt && git add file.txt && git commit -qm base",
    (mkdirSync(at, { recursive: true }), at),
  );

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "describe-"));
  const home = join(dir, "home");
  for (const sub of ["bin", "home", "tmp", "run"]) {
    mkdirSync(join(dir, sub), { mode: 0o700 });
  }
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("XDG_STATE_HOME", join(home, ".local/state"));
  vi.stubEnv("XDG_DATA_HOME", join(home, ".local/share"));
  vi.stubEnv("XDG_CACHE_HOME", join(home, ".cache"));
  vi.stubEnv("XDG_RUNTIME_DIR", join(dir, "run"));
  vi.stubEnv("TMPDIR", join(dir, "tmp"));
  vi.stubEnv("BERCAIL_SCRATCH_ROOT", join(dir, "scratch"));
  vi.stubEnv("BERCAIL_CONFIG", undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "gitconfig"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CEILING_DIRECTORIES", dir);
  vi.stubEnv("PATH", `${join(dir, "bin")}:${process.env.PATH}`);
  sh("git config --global init.defaultBranch main", dir);
  repo = join(dir, "repo");
  gitInit(repo);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// The status the compiled bercail exits with for ERROR.
const exitCode = (error: unknown) =>
  typeof error === "object" && error !== null && Runtime.errorExitCode in error
    ? Number((error as Record<string, unknown>)[Runtime.errorExitCode])
    : 1;

interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

// Pass the checkout explicitly: the in-process command shares the runner's cwd.
const describe = (sub: string, ...words: Array<string>): Promise<Ran> => describeIn(repo, sub, ...words, repo);

// A stdout that faults on its first write, as a broken runtime would.
let faultyStdout = false;

const describeIn = (cwd: string, sub: string, ...words: Array<string>): Promise<Ran> => {
  if (VIA_BASH) {
    const ran = spawnSync(
      "bash",
      [
        "-c",
        'set -euo pipefail; source "$0/lib/common.sh"; source "$0/lib/describe.sh"; cmd_describe "$@"',
        ROOT,
        sub,
        ...words,
      ],
      { cwd, env: process.env, encoding: "utf8" },
    );
    return Promise.resolve({ stdout: ran.stdout, stderr: ran.stderr, status: ran.status ?? 1 });
  }
  const captured = capturedStdio();
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(
      runCli(["describe", sub, ...words]).pipe(
        Effect.provideService(
          Stdio.Stdio,
          faultyStdout
            ? Stdio.make({ ...captured.stdio, stdout: () => Sink.forEach(() => Effect.die(new Error("stdout broke"))) })
            : captured.stdio,
        ),
      ),
    );
    const text = (lines: ReadonlyArray<unknown>) => lines.map((line) => `${String(line)}\n`).join("");
    return {
      stdout: text(yield* TestConsole.logLines) + captured.text(),
      stderr: text(yield* TestConsole.errorLines),
      status: Exit.isSuccess(exit) ? 0 : exitCode(Cause.squash(exit.cause)),
    };
  }).pipe(
    Effect.provide(
      platformLayer({ os: "linux", target: "linux-x64" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, TestConsole.layer)),
        Layer.provideMerge(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...process.env } as Record<string, string> })),
        ),
      ),
    ),
    Effect.runPromise,
  );
};

const json = async (...words: Array<string>) => JSON.parse((await describe("check", "--json", ...words)).stdout);
const changeOf = async () => (await json()).change;
const both = (ran: Ran) => ran.stderr + ran.stdout;

// A change with evidence and a stamped plain description.
const described = async () => {
  sh("change; evidence; plain_body | description 'file: add a line'");
  const stamped = await describe("stamp");
  expect(stamped.status, stamped.stderr).toBe(0);
};

// The repo's desk, t2, started on MODEL.
const deskRecord = (model: string) => {
  const sessions = join(dir, "home/.local/state/bercail/desk-sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, "t2.json"),
    JSON.stringify({ address: "t2", cwd: sh("pwd -P").trim(), harness: "pi", args: ["--model", model] }),
  );
};

// An hc that knows one terminal, t2, with LABELS.
const terminal = (labels: Record<string, string>) =>
  writeFileSync(
    join(dir, "bin/hc"),
    `#!/bin/sh\n[ "$*" = "get t2 --json" ] || exit 1\necho '${JSON.stringify({ address: "t2", labels })}'\n`,
    { mode: 0o755 },
  );

const descriptionText = () => readFileSync(join(repo, ".bercail/description.md"), "utf8");

posixOnly(
  "template: .github/ wins over the root and docs/, in any case; a template dir is a choice, never a pick",
  async () => {
    sh(
      "mkdir -p .github docs && printf '# Root\\n' >PULL_REQUEST_TEMPLATE.md && printf '# Docs\\n' >docs/pull_request_template.md && git add . && git commit -qm templates",
    );
    expect(await describe("template"), "the root beats docs/").toEqual({
      stdout: "PULL_REQUEST_TEMPLATE.md\n",
      stderr: "",
      status: 0,
    });
    sh("printf '# Hidden\\n' >.github/pull_request_template.md");
    expect((await describe("template")).stdout, ".github/ first").toBe(".github/pull_request_template.md\n");
    sh(
      "git rm -q PULL_REQUEST_TEMPLATE.md docs/pull_request_template.md && rm .github/pull_request_template.md && mkdir -p .github/PULL_REQUEST_TEMPLATE && printf '# Bug\\n' >.github/PULL_REQUEST_TEMPLATE/bug.md && printf '# Feature\\n' >.github/PULL_REQUEST_TEMPLATE/feature.md",
    );
    expect((await describe("template", "--json")).stdout, "a dir").toBe(
      '{"template":null,"choices":[".github/PULL_REQUEST_TEMPLATE/bug.md",".github/PULL_REQUEST_TEMPLATE/feature.md"]}\n',
    );
    expect((await describe("template")).stdout).toBe(
      "pick one: .github/PULL_REQUEST_TEMPLATE/bug.md, .github/PULL_REQUEST_TEMPLATE/feature.md\n",
    );
  },
);

posixOnly("template: the policy's pr_template pins one or says none; a path outside the repo is ignored", async () => {
  sh("leftlane_template; mkdir -p .bercail docs; printf '# Ours\\n' >docs/pr.md");
  writeFileSync(join(repo, ".bercail/policy.toml"), 'pr_template = "docs/pr.md"\n');
  expect((await describe("template")).stdout, "pinned").toBe("docs/pr.md\n");
  writeFileSync(join(repo, ".bercail/policy.toml"), 'pr_template = "none"\n');
  expect((await describe("template")).stdout, "none").toBe("none\n");
  writeFileSync(join(repo, ".bercail/policy.toml"), 'pr_template = "../elsewhere.md"\n');
  expect(await describe("template"), "a .. path must not count, and describe does not warn").toEqual({
    stdout: ".github/pull_request_template.md\n",
    stderr: "",
    status: 0,
  });
  expect(sh("bercail policy show . 2>&1"), "the policy says why").toContain(
    'pr_template = "../elsewhere.md" is not allowed',
  );
  writeFileSync(join(repo, ".bercail/policy.toml"), 'pr_template = "docs/gone.md"\n');
  expect(await describe("template"), "a pinned file that is not there").toEqual({
    stdout: "",
    stderr: `bercail describe: the policy's pr_template docs/gone.md is not a file in ${repo}\n`,
    status: 1,
  });
});

posixOnly(
  "stamp: needs the description, its title, and checks recorded for the staged tree; then records the tree",
  async () => {
    sh("change");
    expect(await describe("stamp")).toEqual({
      stdout: "",
      stderr: `bercail describe: no ${repo}/.bercail/description.md: write the description first (the describe skill)\n`,
      status: 1,
    });
    sh("printf 'body\\n' | description ''");
    expect((await describe("stamp")).stderr).toBe(
      `bercail describe: ${repo}/.bercail/description.md has no title: in its frontmatter\n`,
    );
    sh("plain_body | description 'file: add a line'");
    const tree = () => sh("git write-tree").trim();
    const noEvidence = (t: string) =>
      `bercail describe: ${repo}/.bercail/validate.json must record the checks for the staged tree ${t}: {tree, checks: [{kind, command, exit_code, evidence}]}\n`;
    expect((await describe("stamp")).stderr, "no evidence").toBe(noEvidence(tree()));
    sh("evidence; change more");
    expect((await describe("stamp")).stderr, "evidence for an older tree").toBe(noEvidence(tree()));
    sh("evidence");
    expect(await describe("stamp")).toEqual({
      stdout: `stamped .bercail/description.md: pr style, tree ${tree().slice(0, 12)}\nthe change: 2 lines in 1 file, stakes low\n`,
      stderr: "",
      status: 0,
    });
    const head = sh("git rev-parse HEAD").trim();
    expect(descriptionText(), "frontmatter").toBe(
      `---\ntitle: file: add a line\ntree: ${tree()}\nbase: ${head}\nstakes: low\nreview: optional\n---\n${PLAIN}`,
    );
    expect(statSync(join(repo, ".bercail/description.md")).mode & 0o777, "mktemp's mode").toBe(0o600);
    expect(sh('bercail describe body; printf "<end>"'), "the body is kept").toBe(`${PLAIN.trimEnd()}${NOBODY}\n<end>`);
  },
);

posixOnly(
  "stamp keeps .bercail/ out of git once, through info/exclude, and leaves a repo that ignores it alone",
  async () => {
    await described();
    const exclude = () => readFileSync(join(repo, ".git/info/exclude"), "utf8");
    expect(exclude().match(/^\.bercail\/\*$/gm), "excluded once").toHaveLength(1);
    expect(exclude().endsWith(".bercail/*\n!.bercail/policy.toml\n")).toBe(true);
    await describe("stamp");
    expect(exclude().match(/^\.bercail\/\*$/gm), "not twice").toHaveLength(1);
    expect(sh("git status --porcelain -- .bercail"), "status shows .bercail").toBe("");

    const other = join(dir, "other");
    gitInit(other);
    sh("printf '.bercail/\\n' >.gitignore && git add .gitignore && git commit -qm ignore", other);
    repo = other;
    await described();
    expect(readFileSync(join(other, ".git/info/exclude"), "utf8"), "the repo already ignores it").not.toContain(
      "bercail",
    );
  },
);

posixOnly(
  "check: a fresh description passes, an edit after the stamp makes it stale, and the commit keeps it fresh",
  async () => {
    await described();
    const tree = sh("git write-tree").trim();
    expect(await describe("check"), "fresh").toEqual({
      stdout: `ok .bercail/description.md: pr style, tree ${tree.slice(0, 12)}\nthe change: 1 line in 1 file, stakes low\n`,
      stderr: "",
      status: 0,
    });
    sh("change again");
    const now = sh("git write-tree").trim();
    expect(await describe("check"), "stale").toEqual({
      stdout: "",
      stderr: `fail: stale: it describes tree ${tree.slice(0, 12)}, the staged tree is ${now.slice(0, 12)}; rerun /validate\n`,
      status: 1,
    });
    sh("! bercail describe body >/dev/null 2>&1");
    sh("git reset -q file.txt && git checkout -q file.txt && change && git commit -qF <(bercail describe commit)");
    expect((await describe("check")).status, "after the commit, HEAD's tree is the one described").toBe(0);
    expect(sh("git log -1 --format=%B"), "the commit message is the description").toBe(
      `file: add a line\n\n${PLAIN.trimEnd()}${NOBODY}\n\n`,
    );
  },
);

posixOnly(
  "check: the template's sections, in order and filled; an empty label line fails, a dropped one warns; no template comment",
  async () => {
    sh("leftlane_template; change; evidence");
    sh(
      "printf '# Summary\\n\\nAdds a line.\\n\\nLoom:\\n\\n# Changes\\n\\n# Notes for the reviewer\\n\\nNone: small.\\n\\n<!-- Describe how to test -->\\n' | description 'file: add a line'",
    );
    await describe("stamp");
    expect(await describe("check"), "must fail").toEqual({
      stdout: "",
      stderr: [
        'fail: the template section "How to test" is missing',
        'fail: the section "Changes" is empty: fill it or write None: <why>',
        'fail: the line "Loom:" is empty: fill it or remove it',
        "fail: a template comment (<!-- -->) is left in",
        "",
      ].join("\n"),
      status: 1,
    });

    sh(
      "printf '# Changes\\n\\nOne line.\\n\\n# Summary\\n\\nAdds a line.\\n\\n# How to test\\n\\nRan the suite.\\n\\n# Notes for the reviewer\\n\\nNone: small.\\n' | description 'file: add a line'",
    );
    await describe("stamp");
    const order = await describe("check");
    expect(order.status, "out of order must fail").toBe(1);
    expect(order.stderr).toContain("fail: the sections are not in the template order\n");

    sh(
      "printf '# Summary\\n\\nAdds a line.\\n\\n# Changes\\n\\nOne line.\\n\\n# How to test\\n\\nRan the suite.\\n\\n# Notes for the reviewer\\n\\nNone: small.\\n' | description 'file: add a line'",
    );
    await describe("stamp");
    const complete = await describe("check");
    expect(complete.status, complete.stderr).toBe(0);
    expect(complete.stderr, "a dropped label warns").toBe('warn: the template line "Loom:" was dropped\n');
  },
);

posixOnly("check: an unreadable beads list cannot clear the description", async () => {
  mkdirSync(join(repo, ".beads"));
  writeFileSync(join(dir, "bin/bd"), `#!/bin/sh\necho '{"error":"store offline"}'\nexit 1\n`, { mode: 0o755 });
  sh("change; evidence; plain_body | description 'repo-abc: add a line'");
  await describe("stamp");
  expect(await describe("check")).toMatchObject({
    status: 1,
    stderr: expect.stringContaining("bd list: store offline"),
  });
});

posixOnly("check: a beads id still fails when bd's workspace gate is busy once", async () => {
  mkdirSync(join(repo, ".beads"));
  const bd = join(dir, "bin/bd");
  writeFileSync(bd, `#!/bin/sh\necho '[{"id":"repo-abc"}]'\n`, { mode: 0o755 });
  sh("change; evidence; plain_body | description 'repo-abc: add a line'");
  await describe("stamp");
  busyOnce(bd, "list");
  expect((await describe("check")).stderr).toContain("fail: repo-abc is a beads id");
});

posixOnly("check: a beads id in the title or body fails; a hyphenated word that is not one passes", async () => {
  mkdirSync(join(repo, ".beads"));
  writeFileSync(
    join(dir, "bin/bd"),
    '#!/usr/bin/env bash\n[[ "$*" == "list --all --json --limit 0" ]] && echo \'[{"id": "repo-tj2"}, {"id": "repo-abc"}]\'\n',
    { mode: 0o755 },
  );
  sh(
    "change; evidence; printf 'Adds a line, as repo-tj2 asks.\\n\\nThe repo-desk mod is unchanged.\\n' | description 'file: add a line'",
  );
  await describe("stamp");
  expect(await describe("check"), "a beads id must fail, and repo-desk is none").toEqual({
    stdout: "",
    stderr: "fail: repo-tj2 is a beads id: state the ask in words; beads ids stay in reports\n",
    status: 1,
  });
  sh("plain_body | description 'repo-abc: add a line'");
  await describe("stamp");
  expect((await describe("check")).stderr, "in the title too").toContain("fail: repo-abc is a beads id");
});

posixOnly(
  "check: a title over 72 characters fails; with commitlint the title must read type(scope): subject",
  async () => {
    sh(`change; evidence; plain_body | description '${"x".repeat(73)}'`);
    await describe("stamp");
    expect((await describe("check")).stderr, "long title").toContain(
      "fail: the title is 73 characters; 72 at most (it is the commit subject)\n",
    );
    sh(
      "printf '{\"extends\": [\"@commitlint/config-conventional\"]}\\n' >.commitlintrc.json; git add .commitlintrc.json; evidence; plain_body | description 'Add a line'",
    );
    await describe("stamp");
    expect((await describe("check")).stderr, "conventional").toBe(
      "fail: this repo uses Conventional Commits (commitlint): the title must read type(scope): subject\n",
    );
    sh("plain_body | description 'feat(file): add a line'");
    await describe("stamp");
    expect((await describe("check")).status, "a conventional title passes").toBe(0);
  },
);

posixOnly("check: a direct-commit repo uses commit style and no template", async () => {
  sh("leftlane_template");
  await described();
  expect((await describe("check")).stderr, "pr style follows the template").toContain(
    'the template section "Summary" is missing',
  );
  writeFileSync(join(repo, ".bercail/policy.toml"), 'integrate = "direct"\n');
  const state = await json();
  expect([state.style, state.template], "commit style").toEqual(["commit", null]);
  expect((await describe("check")).status, "a plain commit message passes").toBe(0);
  await describe("stamp");
  expect(descriptionText(), "commit style records no template").not.toMatch(/^template:/m);
});

posixOnly("check: staged .bercail runtime files fail; a failing check and changes outside the index warn", async () => {
  sh("change; evidence 1; plain_body | description 'file: add a line'");
  await describe("stamp");
  const warned = await describe("check");
  expect(warned.status, "warnings do not fail").toBe(0);
  expect(warned.stderr, "failing check").toBe(
    'warn: the check `bash tests/run.sh` exited 1: say so in the validation, or mark it "expect": "fail" when it is meant to fail\n',
  );
  writeFileSync(join(repo, "scratch.txt"), "scratch\n");
  expect((await describe("check")).stderr, "untracked file").toContain(
    "warn: changes outside the index are not in the described tree: git add them, or keep them out of the change\n",
  );
  rmSync(join(repo, "scratch.txt"));
  sh("git add -f .bercail/description.md; evidence 1");
  await describe("stamp");
  expect((await describe("check")).stderr, "staged runtime file").toContain(
    "fail: .bercail/ runtime files are staged: git rm --cached them; only .bercail/policy.toml is versioned\n",
  );
});

posixOnly(
  "check: a nonzero check marked expect: fail does not warn; an unmarked one beside it still does",
  async () => {
    sh(`change; mkdir -p .bercail; jq -n --arg t "$(git write-tree)" '{tree: $t, checks: [
    {kind: "test", command: "bats red-first.bats", exit_code: 1, expect: "fail", evidence: "fails on HEAD, as it should"},
    {kind: "test", command: "bash tests/run.sh", exit_code: 2, evidence: "one failure"}]}' >.bercail/validate.json
    plain_body | description 'file: add a line'`);
    await describe("stamp");
    const out = await describe("check");
    expect(out.status, "warnings do not fail").toBe(0);
    expect(out.stderr).toBe(
      'warn: the check `bash tests/run.sh` exited 2: say so in the validation, or mark it "expect": "fail" when it is meant to fail\n',
    );
  },
);

posixOnly(
  "check: evidence that starts with a missing file fails; an existing file, a {a,b} group and prose pass",
  async () => {
    await described();
    sh(
      `mkdir -p .bercail/verify "${dir}/out" && : >.bercail/verify/tests.out && : >"${dir}/out/a.log" && : >"${dir}/out/b.log" && : >"$HOME/home.log"`,
    );
    const tree = sh("git write-tree").trim();
    const withEvidence = (...evidence: Array<string>) =>
      writeFileSync(
        join(repo, ".bercail/validate.json"),
        JSON.stringify({
          tree,
          checks: evidence.map((e) => ({ kind: "test", command: "bash tests/run.sh", exit_code: 0, evidence: e })),
        }),
      );
    withEvidence(
      ".bercail/verify/tests.out: 3 passed",
      `${dir}/out/{a,b}.log; both passed`,
      "~/home.log: ok",
      "inline/same-script: 26 ms",
      "all passed",
    );
    const fine = await describe("check");
    expect(fine.status, `files that exist and prose pass: ${fine.stderr}`).toBe(0);
    const missing = (path: string, why = "rerun the check and point its evidence at the output") =>
      `fail: the evidence file ${path} of \`bash tests/run.sh\` does not exist: ${why}\n`;
    withEvidence(`${dir}/out/gone.log: 9 passed`);
    expect(await describe("check"), "absolute").toEqual({
      stdout: "",
      stderr: missing(`${dir}/out/gone.log`),
      status: 1,
    });
    withEvidence(".bercail/verify/gone.out (expected failure)");
    expect((await describe("check")).stderr, "relative").toBe(missing(".bercail/verify/gone.out"));
    withEvidence(`${dir}/out/{a,c}.log: both passed`);
    expect((await describe("check")).stderr, "brace group").toBe(missing(`${dir}/out/c.log`));
    // A live run's scratch folder: the file is missing, not the folder.
    const live = sh(`bercail scratch dir ${process.pid}`);
    withEvidence(`${live}/gone.log: ok`);
    expect((await describe("check")).stderr, "live scratch").toBe(missing(`${live}/gone.log`));
    // A run's folder that is gone: the hint says why.
    withEvidence(`${dir}/scratch/999999999/gone.log: ok`);
    expect((await describe("check")).stderr, "gone scratch").toBe(
      missing(
        `${dir}/scratch/999999999/gone.log`,
        "its per-process scratch folder is gone. Bercail clears it when the agent exits, including on desk restart. Rerun /validate with logs under .bercail/verify/",
      ),
    );
  },
);

posixOnly("check: a trunk with commits the branch is not on warns that the base moved, and never fails", async () => {
  sh("git checkout -qb feat");
  await described();
  const fresh = await describe("check");
  expect(fresh.status).toBe(0);
  expect(fresh.stderr, "a fresh base must not warn").toBe("");
  sh(
    `git init -q --bare "${dir}/origin.git" && git remote add origin "${dir}/origin.git" && git push -q origin "$(git commit-tree 'main^{tree}' -p main -m 'landed elsewhere'):refs/heads/main"`,
  );
  const moved = await describe("check");
  expect(moved.status, "a moved base warns, it does not fail").toBe(0);
  expect(moved.stderr, "origin moved").toBe(
    "warn: the base moved: origin/main has 1 commit(s) this change is not on; run bercail catch-up <worktree> for a staged patch (otherwise rebase, restack or merge), then rerun /validate\n",
  );
  sh('git update-ref refs/heads/main "$(git rev-parse origin/main)" && git remote remove origin');
  expect((await describe("check")).stderr, "local trunk moved").toContain("warn: the base moved: main has 1 commit(s)");
});

posixOnly("the staged tree comes from the index git uses, and an index it cannot read fails", async () => {
  await described();
  const tree = sh("git write-tree").trim();
  cpSync(join(repo, ".git/index"), join(repo, "alternate"));
  sh("git rm -q --cached file.txt");
  vi.stubEnv("GIT_INDEX_FILE", "alternate");
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const alternate = await describeIn(dir, "check", "repo");
    expect(alternate.status, `a relative GIT_INDEX_FILE is read from the repo: ${alternate.stderr}`).toBe(0);
  } finally {
    process.chdir(cwd);
    vi.stubEnv("GIT_INDEX_FILE", undefined);
  }
  sh(`git read-tree ${tree}`);
  chmodSync(join(repo, ".git/index"), 0o000);
  if (process.getuid?.() !== 0) {
    expect(await describe("check"), "an unreadable index").toEqual({
      stdout: "",
      stderr: `bercail describe: cannot write the index's tree in ${repo} (a merge in progress?)\n`,
      status: 1,
    });
  }
  chmodSync(join(repo, ".git/index"), 0o600);
});

posixOnly(
  "stakes: a staged path the policy's high_stakes names makes the change high-stakes, and stamp records it",
  async () => {
    sh('committed_policy \'high_stakes = """\\nlib/\\ninstall.sh\\n"""\\n\'');
    await described();
    expect(descriptionText(), "a path no glob names is low stakes").toContain("stakes: low\nreview: optional\n");
    sh("mkdir -p lib && printf 'x\\n' >lib/policy.sh && git add lib/policy.sh && evidence");
    expect((await describe("stamp")).stdout.split("\n")[1]).toBe(
      "the change: 2 lines in 2 files, stakes high: lib/policy.sh; the person reviews it before it is committed or merged",
    );
    expect(descriptionText(), "frontmatter").toContain("stakes: high\nreview: required\n");
  },
);

posixOnly(
  "stakes: under bercail's own policy, a change to CI's composite setup action is high-stakes, like a workflow",
  async () => {
    mkdirSync(join(repo, ".bercail"));
    cpSync(join(ROOT, ".bercail/policy.toml"), join(repo, ".bercail/policy.toml"));
    sh("git add -f .bercail/policy.toml && git commit -qm policy");
    for (const path of [".github/actions/setup/action.yml", ".github/workflows/ci.yml"]) {
      sh(
        `git reset -q && mkdir -p "${path.replace(/\/[^/]*$/, "")}" && printf 'x\\n' >>"${path}" && git add "${path}"`,
      );
      const change = await changeOf();
      expect([change.stakes, change.high_stakes], path).toEqual(["high", [path]]);
    }
  },
);

posixOnly("stakes: an edit to the policy file, staged or not, makes the change high-stakes", async () => {
  sh("committed_policy 'high_stakes = [\"lib/\"]\\n'; mkdir -p lib && printf 'x\\n' >lib/a.sh && git add lib/a.sh");
  writeFileSync(join(repo, ".bercail/policy.toml"), "high_stakes = []\n");
  const unstaged = await changeOf();
  expect([unstaged.stakes, unstaged.high_stakes, unstaged.review], "an unstaged edit lowered the stakes").toEqual([
    "high",
    [".bercail/policy.toml"],
    "required",
  ]);
  sh("git add -f .bercail/policy.toml");
  expect((await changeOf()).high_stakes, "a staged edit").toEqual([".bercail/policy.toml"]);
});

posixOnly(
  "stakes: once the change is committed, check measures it from the commit the stamp saw, never a made-up one",
  async () => {
    sh('committed_policy \'integrate = "direct"\\nhigh_stakes = ["file.txt"]\\n\'');
    await described();
    const before = await changeOf();
    // A base: that is no ancestor of HEAD, here a commit of the index itself, is ignored.
    sh('sed -i "s/^base: .*/base: $(git commit-tree "$(git write-tree)" -p HEAD -m forged)/" .bercail/description.md');
    expect(await changeOf(), "a forged base lowered the stakes").toEqual(before);
    await describe("stamp");
    sh("git commit -qF <(bercail describe commit --reviewed-by Simon)");
    const after = await changeOf();
    expect(after, "the committed change").toEqual(before);
    expect([after.files, after.lines, after.stakes]).toEqual([1, 1, "high"]);
    expect(sh("bercail describe commit 2>&1 || true"), "the gate holds after the commit").toContain(
      "pass --reviewed-by",
    );

    writeFileSync(join(repo, ".bercail/policy.toml"), 'integrate = "direct"\n');
    sh("git add -f .bercail/policy.toml; change again; evidence; plain_body | description 'file: add another line'");
    await describe("stamp");
    sh("git commit -qF <(bercail describe commit --reviewed-by Simon)");
    expect((await changeOf()).high_stakes, "a committed policy edit lowered the stakes").toEqual([
      ".bercail/policy.toml",
    ]);
  },
);

posixOnly(
  "stakes: a staged merge of the trunk is measured against the trunk, not as the trunk's own files, before and after its commit",
  async () => {
    sh(`committed_policy 'high_stakes = ["lib/"]\\n'
      git checkout -qb feat
      printf 'doc\\n' >notes.md && git add notes.md && git commit -qm notes
      git checkout -q main
      mkdir -p lib && printf 'a\\nb\\n' >lib/a.sh
      printf 'high_stakes = ["lib/"]\\ndiff_budget = 500\\n' >.bercail/policy.toml
      git add lib && git add -f .bercail/policy.toml && git commit -qm 'trunk: lib'
      git checkout -q feat
      git merge -q --no-commit --no-ff main
      printf 'more\\n' >>notes.md && git add notes.md
      evidence
      plain_body | description 'notes: add a line'`);
    const stamped = await describe("stamp");
    expect(stamped.stdout).toContain(
      "the change: 2 lines in 1 file, stakes low, measured against main, the trunk side of this merge\n",
    );
    const main = sh("git rev-parse main").trim();
    expect(descriptionText(), "the stamp's base").toContain(`\nbase: ${main}\n`);
    const staged = await changeOf();
    expect(staged).toEqual({
      files: 1,
      lines: 2,
      left_out: { files: 0, lines: 0 },
      stakes: "low",
      high_stakes: [],
      against: "main",
      review: "optional",
      // The trunk's bigger budget waits for trust.
      diff_budget: 400,
      over_budget: false,
    });
    const out = await describe("check");
    expect(out.status, out.stderr).toBe(0);
    expect(out.stderr, "the trunk's tip is merged in").not.toContain("base moved");
    // A stamp naming the branch's HEAD does not choose the range of a merge under way.
    sh('sed -i "s/^base: .*/base: $(git rev-parse HEAD)/" .bercail/description.md');
    expect(await changeOf(), "the stamp's base won").toEqual(staged);
    await describe("stamp");
    sh("git commit -qF <(bercail describe commit)");
    expect(await changeOf(), "the committed merge").toEqual(staged);
    sh("git update-ref refs/heads/main \"$(git commit-tree 'main^{tree}' -p main -m later)\"");
    const later = await describe("check");
    expect(later.stderr, "the trunk moved past the merge").toContain("warn: the base moved: main has 1 commit(s)");
    expect(later.stdout, "the side is no longer main's tip").toContain(
      `measured against ${main.slice(0, 12)} on main,`,
    );
  },
);

posixOnly(
  "stakes: against the trunk's side, the policy file still counts: one on disk the trunk lacks, ignored or not, and a mode change",
  async () => {
    sh(
      "git checkout -qb feat && git checkout -q main && printf 'x\\n' >trunk.txt && git add trunk.txt && git commit -qm trunk && git checkout -q feat && git merge -q --no-commit --no-ff main",
    );
    const merging = await changeOf();
    expect([merging.against, merging.stakes]).toEqual(["main", "low"]);
    sh(
      "mkdir -p .bercail && printf 'high_stakes = []\\n' >.bercail/policy.toml && printf '.bercail/policy.toml\\n' >>.git/info/exclude",
    );
    expect((await changeOf()).high_stakes, "an ignored policy on disk").toEqual([".bercail/policy.toml"]);
    sh(`rm .bercail/policy.toml && git merge --abort && git checkout -q main
      committed_policy 'high_stakes = []\\n'
      git checkout -q feat && git merge -q --no-commit --no-ff main
      chmod +x .bercail/policy.toml && git add -f .bercail/policy.toml`);
    expect((await changeOf()).high_stakes, "a mode change").toEqual([".bercail/policy.toml"]);
  },
);

posixOnly(
  "stakes: a merge of a local trunk ahead of origin's is measured from HEAD, so its unpushed commits count",
  async () => {
    sh(`committed_policy 'high_stakes = ["lib/"]\\n'
    git init -q --bare "${dir}/origin.git" && git remote add origin "${dir}/origin.git"
    git push -q origin main && git fetch -q origin
    git checkout -qb feat && git checkout -q main
    mkdir -p lib && printf 'a\\n' >lib/a.sh && git add lib && git commit -qm 'local only'
    git checkout -q feat && git merge -q --no-commit --no-ff main`);
    const change = await changeOf();
    expect([change.against, change.stakes, change.high_stakes], "the local trunk's commit was left out").toEqual([
      null,
      "high",
      ["lib/a.sh"],
    ]);
  },
);

posixOnly("stakes: review = always makes a low-stakes change wait for the person", async () => {
  mkdirSync(join(dir, "home/.config/bercail"), { recursive: true });
  writeFileSync(join(dir, "home/.config/bercail/config.toml"), `[policy."${repo}"]\nreview = "always"\n`);
  sh("change");
  const change = await changeOf();
  expect([change.stakes, change.review]).toEqual(["low", "required"]);
});

posixOnly(
  "size: a change over the diff budget warns and never fails; lockfiles, generated and binary files are left out",
  async () => {
    sh(`mkdir -p .bercail
      printf 'diff_budget = 5\\n' >.bercail/policy.toml
      printf 'gen.js linguist-generated\\n' >.gitattributes
      seq 1 3 >notes.txt; seq 1 90 >package-lock.json; seq 1 90 >gen.js; printf '\\0\\1\\2' >logo.bin
      git add .gitattributes notes.txt package-lock.json gen.js logo.bin
      evidence; plain_body | description 'notes: add lines'`);
    await describe("stamp");
    const change = await changeOf();
    expect([change.lines, change.files, change.left_out, change.over_budget], "counted").toEqual([
      4,
      5,
      { files: 3, lines: 180 },
      false,
    ]);
    expect(both(await describe("check")), "4 lines warned").not.toContain("diff budget");
    sh("seq 4 5 >>notes.txt; git add notes.txt; evidence");
    await describe("stamp");
    const over = await describe("check");
    expect(over.status, "over the budget failed the check").toBe(0);
    expect(over.stderr).toBe(
      "warn: the change is 6 lines added and removed, over the diff budget of 5 (lockfiles and generated files left out): split it, or say in the description why it is one change\n",
    );
  },
);

posixOnly("options: describe's errors for check, stamp and template, before it reads the checkout", async () => {
  const err = (message: string, status = 1) => ({ stdout: "", stderr: `bercail describe: ${message}\n`, status });
  for (const [sub, flag, args, bashError] of [
    ["check", "--bogus", [], "unknown option: --bogus"],
    ["stamp", "--out", ["x.md"], "--out goes with title, body or commit"],
    ["template", "--out", [], "--out takes the file to write the text to"],
    ["check", "--reviewed-by", [""], "--reviewed-by takes the reviewer's name"],
    ["check", "--checkpoints", [], "--checkpoints takes the base ref, as in --checkpoints origin/main"],
  ] as const) {
    expect(await describeIn(repo, sub, flag, ...args)).toEqual(
      VIA_BASH
        ? err(bashError, 2)
        : {
            stdout: "",
            stderr: `bercail describe ${sub}: unknown option ${flag}; run bercail describe ${sub} --help\n`,
            status: 2,
          },
    );
  }
  expect(await describeIn(repo, "check", join(dir, "nowhere")), "not a checkout").toEqual(
    err(`${join(dir, "nowhere")} is not a git checkout`),
  );
  expect(await describeIn(repo, "check", "--json", repo), "no description").toEqual({
    stdout: `${JSON.stringify({
      file: `${repo}/.bercail/description.md`,
      tree: null,
      current_tree: sh("git write-tree").trim(),
      stale: true,
      change: {
        files: 0,
        lines: 0,
        left_out: { files: 0, lines: 0 },
        stakes: "low",
        high_stakes: [],
        against: null,
        review: "optional",
        diff_budget: 400,
        over_budget: false,
      },
      fails: [`no ${repo}/.bercail/description.md: run /validate`],
      warns: [],
    })}\n`,
    stderr: "",
    status: 1,
  });
});

// title, body and commit, moved from tests/describe.bats.

// The plain body as describe reads it: $(...) drops its last line break.
const BODY = PLAIN.slice(0, -1);

posixOnly(
  "title: a YAML-quoted title gives the subject a plain one does; a subject still in quotes fails",
  async () => {
    await described();
    const plain = await describe("commit");
    expect(plain.status, plain.stderr).toBe(0);
    const restamp = async (title: string) => {
      sh(`plain_body | description ${title}`);
      expect((await describe("stamp")).status).toBe(0);
    };
    await restamp(`'"file: add a line"'`);
    expect(await describe("commit"), "double-quoted").toEqual(plain);
    await restamp(`"'file: add a line'"`);
    expect(await describe("commit"), "single-quoted").toEqual(plain);
    await restamp(`"'file''s line: say \\"hi\\"'"`);
    expect((await describe("title")).stdout, "single-quoted escape").toBe(`file's line: say "hi"\n`);
    await restamp(`'"file: say \\"hi\\""'`);
    expect((await describe("title")).stdout, "double-quoted escape").toBe(`file: say "hi"\n`);
    await restamp(`'"\\"file: add a line\\""'`);
    expect(await describe("commit"), "a quoted subject").toEqual({
      stdout: "",
      stderr:
        "fail: the title is in quotes, and the commit subject would keep them: write title: <subject> without them\nbercail describe: not printing a description that fails the check\n",
      status: 1,
    });
    await restamp(`'"file: one\\ntwo"'`);
    const out = join(dir, "title.txt");
    const two = await describe("title", "--out", out);
    expect([two.status, two.stderr.split("\n")[0]], "a two-line subject").toEqual([
      1,
      "fail: the title holds a line break; the commit subject and the forge's title are one line",
    ]);
    expect(() => statSync(out), "no file for a refusal").toThrow();
  },
);

posixOnly(
  "title, body and commit print the text for git and the forges; with no description they say /validate",
  async () => {
    await described();
    expect(await describe("title")).toEqual({ stdout: "file: add a line\n", stderr: "", status: 0 });
    expect(await describe("body")).toEqual({ stdout: `${BODY}${NOBODY}\n`, stderr: "", status: 0 });
    expect(await describe("commit")).toEqual({
      stdout: `file: add a line\n\n${BODY}${NOBODY}\n`,
      stderr: "",
      status: 0,
    });
    rmSync(join(repo, ".bercail/description.md"));
    expect(await describe("commit")).toEqual({
      stdout: "",
      stderr: `fail: no ${repo}/.bercail/description.md: run /validate\nbercail describe: not printing a description that fails the check\n`,
      status: 1,
    });
  },
);

posixOnly("title, body and commit take no index lock, and print the check's warnings on stderr", async () => {
  sh("change; evidence 1; plain_body | description 'file: add a line'");
  expect((await describe("stamp")).status).toBe(0);
  writeFileSync(join(repo, ".git/index.lock"), "");
  const warn =
    'warn: the check `bash tests/run.sh` exited 1: say so in the validation, or mark it "expect": "fail" when it is meant to fail\n';
  expect(await describe("title")).toEqual({ stdout: "file: add a line\n", stderr: warn, status: 0 });
  expect(await describe("body")).toEqual({ stdout: `${BODY}${NOBODY}\n`, stderr: warn, status: 0 });
  expect(await describe("commit")).toEqual({
    stdout: `file: add a line\n\n${BODY}${NOBODY}\n`,
    stderr: warn,
    status: 0,
  });
});

posixOnly("--out writes the text describe prints, and a refusal removes the file", async () => {
  await described();
  const body = join(dir, "body.md");
  expect(await describe("body", "--out", body)).toEqual({ stdout: "", stderr: "", status: 0 });
  expect(readFileSync(body, "utf8")).toBe((await describe("body")).stdout);
  const msg = join(dir, "msg");
  expect((await describe("commit", "--out", msg)).status).toBe(0);
  expect(readFileSync(msg, "utf8")).toBe((await describe("commit")).stdout);
  sh("change other");
  expect((await describe("body", "--out", body)).status, "stale").toBe(1);
  expect(() => statSync(body), "a refusal left the older text").toThrow();
  writeFileSync(body, "older\n");
  expect(await describeIn(repo, "body", "--out", body, join(dir, "no-repo")), "outside a checkout").toEqual({
    stdout: "",
    stderr: `bercail describe: ${join(dir, "no-repo")} is not a git checkout\n`,
    status: 1,
  });
  expect(() => statSync(body), "a refusal outside a checkout left the older text").toThrow();
});

posixOnly(
  "provenance: the desk's recorded model, the reviewer only when given, the policy's form, never by hand",
  async () => {
    deskRecord("claude-bridge/claude-opus-5-5:high");
    terminal({});
    await described();
    const line = "Written with bercail (Pi, claude-opus-5-5)";
    expect((await describe("body")).stdout.split("\n").at(-2)).toBe(`${line}; not yet reviewed`);
    expect((await describe("commit", "--reviewed-by", "Simon")).stdout.split("\n").at(-2)).toBe(
      `${line}; reviewed by Simon`,
    );
    writeFileSync(join(repo, ".bercail/policy.toml"), 'provenance = "trailer"\n');
    expect((await describe("commit", "--reviewed-by", "Simon")).stdout).toBe(
      `file: add a line\n\n${BODY}\n\nAssisted-by: bercail (Pi, claude-opus-5-5)\nReviewed-by: Simon\n`,
    );
    expect((await describe("body")).stdout, "trailer, no reviewer").toBe(
      `${BODY}\n\nAssisted-by: bercail (Pi, claude-opus-5-5)\n`,
    );
    writeFileSync(join(repo, ".bercail/policy.toml"), 'provenance = "none"\n');
    expect((await describe("body")).stdout, "none").toBe(`${BODY}\n`);
    expect(await describe("body", "--reviewed-by", ""), "an empty reviewer").toEqual({
      stdout: "",
      stderr: VIA_BASH
        ? "bercail describe: --reviewed-by takes the reviewer's name\n"
        : "bercail describe body: Missing value for flag --reviewed-by. Expected: the reviewer's name; run bercail describe body --help\n",
      status: 2,
    });
    writeFileSync(join(repo, ".bercail/policy.toml"), 'provenance = "always"\n');
    expect(sh("bercail policy show . 2>&1"), "the policy says why").toContain('provenance = "always" is not allowed');
    sh(
      "{ plain_body; printf '\\nWritten with bercail (Pi, gpt-6); reviewed by Simon\\n'; } | description 'file: add a line'; change again; evidence",
    );
    expect((await describe("stamp")).status).toBe(0);
    expect((await describe("check")).stderr, "never by hand").toContain("fail: a provenance line is written by hand");
  },
);

// Only the compiled stamp asks hc: bash's twin is left for these tests alone.
it.skipIf(process.platform === "win32" || VIA_BASH)(
  "provenance: the models that answered the lead, not the one its desk started on",
  async () => {
    const line = async () => (await describe("body")).stdout.split("\n").at(-2);
    deskRecord("openai/gpt-6.3-astra:high");
    terminal({ "bercail.worked.t2": "claude-opus-5-6", "bercail.worked.t9": "claude-sonnet-5-6" });
    await described();
    expect(descriptionText(), "the frontmatter's agent").toContain("\nagent: Pi, claude-opus-5-6\n");
    expect(await line(), "a stand-in did it all; a builder is not the lead").toBe(
      "Written with bercail (Pi, claude-opus-5-6); not yet reviewed",
    );
    terminal({ "bercail.worked.t2": "gpt-6.3-astra,claude-opus-5-6" });
    await described();
    expect(await line(), "both answered").toBe(
      "Written with bercail (Pi, gpt-6.3-astra, claude-opus-5-6); not yet reviewed",
    );
    const started = "Written with bercail (Pi, gpt-6.3-astra); not yet reviewed";
    terminal({ "bercail.worked.t9": "claude-sonnet-5-6" });
    await described();
    expect(await line(), "a lead with no label").toBe(started);
    writeFileSync(join(dir, "bin/hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await described();
    expect(await line(), "a terminal hc does not know").toBe(started);
  },
);

posixOnly(
  "commit: a change the person reviews first needs --reviewed-by where the repo commits straight to main",
  async () => {
    sh(String.raw`committed_policy 'integrate = "direct"\nhigh_stakes = ["file.txt"]\n'`);
    await described();
    expect(await describe("commit")).toEqual({
      stdout: "",
      stderr:
        'bercail describe: 1 line in 1 file, stakes high: file.txt; the person reviews it before it is committed or merged, and this repo commits straight to main: once they gave their LGTM, pass --reviewed-by "<their name>"\n',
      status: 1,
    });
    expect((await describe("commit", "--reviewed-by", "Simon")).stdout.split("\n").at(-2)).toBe(
      "Written with bercail; reviewed by Simon",
    );
    expect((await describe("body")).status, "body is not gated").toBe(0);
  },
);

posixOnly("commit: a PR repo's commit and a low-stakes change need no reviewer", async () => {
  sh(String.raw`committed_policy 'integrate = "pr"\nhigh_stakes = ["file.txt"]\n'`);
  await described();
  expect((await describe("commit")).status, "a PR repo").toBe(0);
  sh(String.raw`committed_policy 'integrate = "direct"\n'`);
  await described();
  expect((await describe("commit")).status, "low stakes").toBe(0);
});

posixOnly("--checkpoints: the branch's Entire-Checkpoint trailers, once each, in the provenance's block", async () => {
  sh("git commit -qm base --allow-empty");
  const base = sh("git rev-parse HEAD").trim();
  sh(String.raw`git commit -q --allow-empty -m $'one\n\nEntire-Checkpoint: 01AAA'
    git commit -q --allow-empty -m $'two\n\nEntire-Checkpoint: 01BBB\nEntire-Checkpoint: 01AAA'
    git commit -q --allow-empty -m 'three, no agent'`);
  await described();
  const points = "Entire-Checkpoint: 01AAA\nEntire-Checkpoint: 01BBB";
  expect((await describe("body", "--checkpoints", base)).stdout).toBe(`${BODY}${NOBODY}\n\n${points}\n`);
  expect((await describe("body", "--checkpoints", "HEAD")).stdout, "nothing since HEAD").toBe(`${BODY}${NOBODY}\n`);
  writeFileSync(join(repo, ".bercail/policy.toml"), 'provenance = "trailer"\n');
  expect((await describe("commit", "--reviewed-by", "Simon", "--checkpoints", base)).stdout).toBe(
    `file: add a line\n\n${BODY}\n\nAssisted-by: bercail\nReviewed-by: Simon\n${points}\n`,
  );
  writeFileSync(join(repo, ".bercail/policy.toml"), 'provenance = "none"\n');
  expect((await describe("body", "--checkpoints", base)).stdout).toBe(`${BODY}\n\n${points}\n`);
  expect(await describe("body", "--checkpoints", "nope")).toEqual({
    stdout: "",
    stderr: "bercail describe: --checkpoints nope names no commit; pass the base the branch's commits sit on\n",
    status: 1,
  });
});

posixOnly("--out makes its file before the check reads the checkout, as bash's redirection did", async () => {
  // A PR repo with an empty template folder: the file made there is a template choice.
  sh(String.raw`committed_policy 'integrate = "pr"\n'; mkdir -p .github/PULL_REQUEST_TEMPLATE`);
  await described();
  const proposal = join(repo, ".github/PULL_REQUEST_TEMPLATE/proposal.md");
  const refused = await describe("body", "--out", proposal);
  expect([refused.status, refused.stdout], "a template choice").toEqual([1, ""]);
  expect(refused.stderr).toContain(
    "fail: pick a template: template: <one of .github/PULL_REQUEST_TEMPLATE/proposal.md>",
  );
  expect(() => statSync(proposal), "no file for a refusal").toThrow();
  // One in the checkout is a change outside the index: a warning, and the text.
  const local = join(repo, "local-message");
  const warned = await describe("body", "--out", local);
  expect([warned.status, warned.stdout, warned.stderr]).toEqual([
    0,
    "",
    "warn: changes outside the index are not in the described tree: git add them, or keep them out of the change\n",
  ]);
  expect(readFileSync(local, "utf8")).toBe(`${BODY}${NOBODY}\n`);
});

// setfacl, which makes new files in a folder read-only to their owner, where the host has it.
const hasSetfacl = spawnSync("sh", ["-c", "command -v setfacl"]).status === 0;

it.skipIf(process.platform === "win32" || !hasSetfacl)(
  "--out writes through the file it opened: one made read-only by the folder's default ACL still gets the text",
  async () => {
    await described();
    const folder = join(dir, "readonly");
    mkdirSync(folder);
    sh(`setfacl -d -m u::r--,g::---,o::--- "${folder}"`, dir);
    const out = join(folder, "body.md");
    expect(await describe("body", "--out", out)).toEqual({ stdout: "", stderr: "", status: 0 });
    expect([readFileSync(out, "utf8"), statSync(out).mode & 0o777]).toEqual([`${BODY}${NOBODY}\n`, 0o400]);
  },
);

posixOnly(
  "validate.json is one JSON value: a stream of two, which jq would read one at a time, fails the check",
  async () => {
    await described();
    sh(
      "cat .bercail/validate.json .bercail/validate.json >.bercail/two.json && mv .bercail/two.json .bercail/validate.json",
    );
    const body = await describe("body", "--out", join(dir, "body.md"));
    expect([body.status, body.stdout]).toEqual([1, ""]);
    expect(body.stderr).toContain("does not record checks for tree");
    expect(() => statSync(join(dir, "body.md")), "no file for a refusal").toThrow();
  },
);

// /dev/full, which refuses every write, where the host has it.
const hasDevFull = (() => {
  try {
    return statSync("/dev/full").isCharacterDevice();
  } catch {
    return false;
  }
})();

it.skipIf(!hasDevFull)("a write to stdout that fails fails the command, as bash's printf did", async () => {
  await described();
  const full = openSync("/dev/full", "w");
  try {
    const ran = VIA_BASH
      ? spawnSync(
          "bash",
          [
            "-c",
            'set -euo pipefail; source "$0/lib/common.sh"; source "$0/lib/describe.sh"; cmd_describe "$@"',
            ROOT,
            "body",
            repo,
          ],
          { cwd: repo, stdio: ["ignore", full, "pipe"], encoding: "utf8" },
        )
      : spawnSync(join(ROOT, "bin/bercail"), ["describe", "body", repo], {
          cwd: repo,
          stdio: ["ignore", full, "pipe"],
          encoding: "utf8",
        });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toMatch(/No space left on device|no space left on device/);
  } finally {
    closeSync(full);
  }
});

posixOnly("--out says when it cannot remove its file after a refusal, and the file stays", async () => {
  await described();
  const folder = join(dir, "out");
  mkdirSync(folder);
  // bd, which the check runs once the file is open, takes the folder's write bit away.
  mkdirSync(join(repo, ".beads"));
  writeFileSync(join(dir, "bin/bd"), `#!/bin/sh\nchmod 500 "${folder}"\necho '[]'\n`, { mode: 0o755 });
  const out = join(folder, "body.md");
  const ran = await describe("body", "--checkpoints", "no-such-base", "--out", out);
  chmodSync(folder, 0o700);
  expect(ran.status).toBe(1);
  expect(ran.stderr).toContain("--checkpoints no-such-base names no commit");
  expect(ran.stderr, "says it is still there").toContain(`cannot remove ${VIA_BASH ? "'" : ""}${out}`);
  expect(statSync(out).size, "the file is still there, empty").toBe(0);
});

posixOnly("--out naming a folder refuses and leaves the folder, as rm -f did", async () => {
  await described();
  const folder = join(dir, "a-folder");
  mkdirSync(folder);
  const ran = await describe("body", "--out", folder);
  expect([ran.status, ran.stdout]).toEqual([1, ""]);
  expect(ran.stderr).toContain(`cannot remove ${VIA_BASH ? "'" : ""}${folder}`);
  expect(statSync(folder).isDirectory(), "the folder is still there").toBe(true);
});

it.skipIf(process.platform === "win32" || VIA_BASH)(
  "a fault while printing says so on stderr, never on stdout",
  async () => {
    await described();
    faultyStdout = true;
    try {
      expect(await describe("body")).toEqual({
        stdout: "",
        stderr: "bercail describe: internal error: stdout broke\n",
        status: 1,
      });
    } finally {
      faultyStdout = false;
    }
  },
);
