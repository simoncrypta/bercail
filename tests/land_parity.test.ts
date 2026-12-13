// src/land.ts and src/repo.ts's gitBackend against lib/land.sh and
// lib/git-backend.sh while both exist: the push filter output for output, the
// CI branch checks, origin's reading for the full wait, the push-CI refusal,
// and the git backend with its warnings and status, on fixture repos built
// with real git.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "@effect/vitest";
import { branchOk, ciBad, fromIso, landFull, noPushCi, pushFilter } from "../src/land.ts";
import { gitBackend } from "../src/repo.ts";
import type { Fixture } from "./parity_harness.ts";
import { cleanup, fixture, nativeRan, ROOT, sh } from "./parity_harness.ts";

const posixOnly = it.skipIf(process.platform === "win32");

let f: Fixture;
afterEach(() => {
  if (f) {
    cleanup(f);
  }
});

// FN ARGS... from lib/land.sh, with the libs bin/bercail loads first, in CWD:
// its stdout, stderr and status. STDIN is its input, as bytes.
const bash = (cwd: string, stdin: Buffer | string, fn: string, ...args: Array<string>) => {
  const ran = spawnSync(
    "bash",
    [
      "-c",
      'set -o pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"; "$@"',
      ROOT,
      fn,
      ...args,
    ],
    // In the UTF-8 locale the port models: in a C locale bash compared the push
    // filters' patterns as bytes, where the port takes characters.
    { cwd, env: { ...process.env, LC_ALL: "C.UTF-8" }, input: stdin },
  );
  return { stdout: ran.stdout.toString("latin1"), stderr: ran.stderr.toString("utf8"), status: ran.status ?? 1 };
};

// The workflow files of tests/land.bats's table and more: the shapes the awk
// program reads, and the ones it calls maybe.
const WORKFLOWS: ReadonlyArray<string> = [
  "",
  "\n",
  "on: push\n",
  "on: push",
  "on:\n  push:\n    branches: [main]\n",
  "on:\n  push:\n    tags: [v*]\n  pull_request:\n",
  "on:\n  push:\n    branches: ['release/**', '!bercail-land/**']\n",
  "on: [pull_request, workflow_dispatch]\n",
  "on:\r\n  push:\r\n    branches:\r\n    - main\r\n",
  'on:\n  push:\n    branches: [main, "bercail-land/**"]\n',
  "on:\n  push:\n    branches: ['bercail-land/*/[0-9a-f]+']\n",
  "on:\n  push:\n    branches: ['bercail-land/**/feature/*']\n",
  'on: ["pull_request", "push"]\n',
  "on:\n- pull_request\n- push\n",
  "on:\n  push:\n    branches: [main,\n      'bercail-land/**']\n",
  "on:\n  push:\n    branches-ignore: ['bercail-land/**']\n",
  "on:\n  push:\n    branches: &b [main]\n",
  "on:\n  push :\n",
  "on:\n  push:\n    branches:\n      - '[a-z]ercail-land/**'\n",
  "on:\n  push:\n    branches: ['it''s-main']\n",
  "on: ! push\n",
  "on:\n  push:\n    tags: [v*]\xc2\x85    branches: [bercail-land/**]\n",
  'on: push\nname: "demo\non:\n  push:\n    branches: [main]\ndemo"\n',
  "on:\n  push:\n    branches:\n      - main\n      - ! bercail-land/**\n",
  "on: push\rjobs:\r  a:\r    runs-on: x\r\n",
  "  on: push\n  name: 'demo''\non:\n  push:\n    branches: [main]\nlast: demo'\n",
  'name: CI\non:\n  push:\n    branches:\n      - main\n      - "ci/**"\n  pull_request:\n',
  "name: Lint\non: pull_request\n",
  "# a comment\nname: x # trailing\non: # events\n  push: # here\n    branches: [main] # only\n",
  "---\non:\n  push:\n    branches: [main]\n...\n",
  "on:\n  push:\n    branches: []\n",
  'on:\n  push:\n    branches: [""]\n',
  "on:\n  push: null\n",
  "on:\n  push: ~\n",
  "on:\n  push: {}\n",
  "on:\n  push: {branches: [main]}\n",
  "on: {push: {branches: [main]}}\n",
  "on:\n  push:\n    branches: main\n",
  "on:\n  push:\n    branches:\n    - main\n    paths: ['src/**']\n",
  "on:\n  push:\n    paths: ['src/**']\n",
  "on:\n  push:\n    tags-ignore: [v*]\n",
  "on:\n  workflow_dispatch:\n  push:\n    branches: ['!main']\n",
  "on:\n  push:\n    branches: ['!main', 'feature/**']\n",
  "on:\n  Push:\n",
  "on:\n  push:\n    branches: [main]\non: pull_request\n",
  "on:\n  push:\n    branches: |\n      main\n",
  "on:\n  push:\n    branches: >-\n      main\n",
  "on:\n  push:\n    branches: *anchor\n",
  'on:\n  push:\n    branches: ["a\\"b"]\n',
  "on:\n  push:\n    branches: [main]\x01\n",
  "on:\n  push:\n    branches: [main]\xe2\x80\xa8\n",
  "on:\n\tpush:\n",
  "on:\n  push:\n    branches: ['main\n",
  "on:\n  push:\n    branches: [main\n",
  "on:\n  push:\n    branches: {a: b\n",
  "on:\n  push:\n    branches:\n      - main: x\n",
  "on:\n  push:\n      branches:\n        - main\n    tags:\n      - v1\n",
  "jobs:\n  a:\n    on: push\n",
  "on: push # comment\n",
  "on: 'push'\n",
  'on: "push"\n',
  "'on': push\n",
  "on:\n  'push':\n    'branches': ['main']\n",
  "on:\n  push:\n    branches:\n      - \"bercail-land/**\"\n      - '!bercail-land/old/**'\n",
  "on:\n  - push\n  - pull_request\n",
  "on:\n  push:\n    branches:\n      -\n      - main\n",
  "on:\n  push:\n    branches: [  main  ,  ,  dev  ]\n",
  "on:\n  push:\n  branches: [main]\n",
  "on:\0\n  push:\n",
  "on:\n  push:\n    branches: [ma#in]\n",
  "on:\n  push:\n    branches: [main] #x\n",
  "on:\n  push:\n    branches: [main]#x\n",
  "x: [a, b\non: push\n",
  "on:\n  push:\n    branches:\n      - 'café/**'\n",
  "on:\n  push:\n    branches:\n      - é?x\n",
];

posixOnly("the push filter reads each workflow as bash's awk does, output for output", () => {
  f = fixture();
  const dir = join(f.dir, "workflows");
  mkdirSync(dir);
  WORKFLOWS.forEach((text, i) => writeFileSync(join(dir, String(i).padStart(5, "0")), Buffer.from(text, "latin1")));
  // One bash for them all, each output after a line of its own.
  const ran = spawnSync(
    "bash",
    [
      "-c",
      'source "$0/lib/common.sh"; source "$0/lib/land.sh"; for f in "$1"/*; do printf "@@%s\\n" "${f##*/}"; _land_push_filter <"$f"; done',
      ROOT,
      dir,
    ],
    { env: process.env },
  );
  const outputs = ran.stdout
    .toString("latin1")
    .split(/^@@\d+\n/m)
    .slice(1);
  expect(outputs).toHaveLength(WORKFLOWS.length);
  WORKFLOWS.forEach((text, i) => {
    expect(pushFilter(text), JSON.stringify(text)).toBe(outputs[i]);
  });
});

// Workflow files put together from the pieces the filter reads, seeded so a
// failure reruns: keys, items, quotes, flow lists, comments, odd bytes.
const generated = (count: number) => {
  let seed = 46;
  const random = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    // The high bits: an LCG's low ones repeat with a short period.
    return Math.floor(seed / 65_536) % n;
  };
  const pick = <T>(all: ReadonlyArray<T>) => all[random(all.length)] as T;
  const indents = ["", "  ", "    ", "      ", "\t", " "];
  const keys = ["on", "push", "branches", "tags", "branches-ignore", "pull_request", "name", "paths", "'on'", '"push"'];
  const values = [
    "",
    " main",
    " [main]",
    " [main, 'bercail-land/**']",
    " ['!x', y]",
    " push",
    " [push, pull_request]",
    " null",
    " ~",
    " {}",
    " &a [b]",
    " |",
    " 'a''b'",
    ' "a\\"b"',
    " [a",
    " # c",
    " {a: b}",
    " x: y",
  ];
  const all: Array<string> = [];
  for (let n = 0; n < count; n++) {
    const lines: Array<string> = [];
    for (let l = random(7) + 1; l > 0; l--) {
      const indent = pick(indents);
      const line =
        random(3) === 0
          ? `- ${pick(["push", "main", "'bercail-land/**'", '"!x"', "x: y", "", "ci/*", "[a]"])}`
          : `${pick(keys)}:${pick(values)}`;
      lines.push(`${indent}${line}${pick(["", "", "", "\r", " # n", "\xc2\x85"])}`);
    }
    // Half of them inside a push trigger's branches, where the filter lists patterns.
    const prefix = random(2) === 0 ? "on:\n  push:\n    branches:\n" : random(3) === 0 ? "" : "on:\n";
    all.push(`${prefix}${lines.join("\n")}${pick(["\n", ""])}`);
  }
  return all;
};

posixOnly("the push filter agrees with bash's awk on 400 generated workflows", () => {
  f = fixture();
  const dir = join(f.dir, "workflows");
  mkdirSync(dir);
  const texts = generated(400);
  texts.forEach((text, i) => writeFileSync(join(dir, String(i).padStart(5, "0")), Buffer.from(text, "latin1")));
  const ran = spawnSync(
    "bash",
    [
      "-c",
      'source "$0/lib/common.sh"; source "$0/lib/land.sh"; for f in "$1"/*; do printf "@@%s\\n" "${f##*/}"; _land_push_filter <"$f"; done',
      ROOT,
      dir,
    ],
    { env: process.env },
  );
  const outputs = ran.stdout
    .toString("latin1")
    .split(/^@@\d+\n/m)
    .slice(1);
  expect(outputs).toHaveLength(texts.length);
  const kinds = new Set<string>();
  texts.forEach((text, i) => {
    expect(pushFilter(text), JSON.stringify(text)).toBe(outputs[i]);
    kinds.add((outputs[i] ?? "").split("\n")[0] ?? "");
  });
  // The generator reaches every answer, not only maybe.
  expect([...kinds].sort()).toEqual(["any", "branches", "maybe", "none"]);
});

posixOnly("the CI branch checks say what bash's do", () => {
  for (const ci of ["main", "feature", "bercail-land/x", "bercail-landx", "x/bercail-land/y"]) {
    for (const full of [false, true]) {
      for (const backend of ["gh", "gt", "origin", "entire"]) {
        const ran = bash(ROOT, "", "_land_ci_bad", ci, full ? "1" : "0", "main", backend);
        expect(ciBad(ci, full, "main", backend), `${ci} ${full} ${backend}`).toBe(ran.stdout);
      }
    }
  }
});

posixOnly("a branch name as written is what bash's _land_branch_ok takes, @{-1} and options not", async () => {
  // Both where this suite runs: @{-1} is read in the repo of the working folder.
  for (const name of [
    "main",
    "feature/x",
    "@{-1}",
    "-x",
    "",
    "a..b",
    "x.lock",
    "a b",
    "café",
    "\uFEFFmain",
    "HEAD",
    "@",
    "a/",
    "bercail-land/feature/<sha>",
  ]) {
    const ran = bash(process.cwd(), "", "_land_branch_ok", name);
    expect((await nativeRan(branchOk(name))).value, JSON.stringify(name)).toBe(ran.status === 0);
  }
});

posixOnly("origin's push URLs read for the full wait as bash's _land_full reads them", async () => {
  f = fixture();
  const cases: ReadonlyArray<string> = [
    "",
    "git remote add origin https://github.com/simoncrypta/bercail.git",
    "git remote add origin https://github.com/simoncrypta/bercail/",
    "git remote add origin git@github.com:simoncrypta/bercail.git",
    "git remote add origin ssh://git@github.com/simoncrypta/bercail",
    "git remote add origin https://github.com/acme/widgets.git",
    "git remote add origin https://github.com/simoncrypta/bercail.git && git remote set-url --push origin git@github.com:someone/bercail.git",
    "git remote add origin x && git remote set-url --add --push origin git@github.com:simoncrypta/bercail && git remote set-url --add --push origin https://example.com/m.git",
    "git remote add origin https://github.com/simoncrypta/bercail.git && mkdir -p .bercail && printf 'integrate = \"direct\"\\n' >.bercail/policy.toml",
  ];
  for (const setup of cases) {
    sh(`git remote remove origin 2>/dev/null || true; rm -rf .bercail; ${setup || ":"}`, f.repo);
    for (const backend of ["gh", "gt"]) {
      const ran = bash(f.repo, "", "_land_full", f.repo, backend);
      const ts = await nativeRan(landFull(f.repo, backend));
      expect({ rc: ts.value.rc, why: "why" in ts.value ? ts.value.why : "" }, `${setup} ${backend}`).toEqual({
        rc: ran.status,
        why: ran.stdout,
      });
    }
  }
});

posixOnly("the push-CI refusal names the same workflows and filters as bash's _land_no_push_ci", async () => {
  f = fixture();
  const trees: ReadonlyArray<Record<string, string>> = [
    {},
    { "ci.yml": "on:\n  push:\n    branches: [main]\n" },
    { "ci.yml": "on:\n  push:\n    branches: [main]\n", "lint.yaml": "on: pull_request\n", "notes.txt": "x" },
    { "ci.yml": "on:\n  push:\n    branches: ['bercail-land/**']\n" },
    { "ci.yml": "on:\n  push:\n    branches: ['bercail-lan?']\n" },
    { "ci.yml": "on:\n  push:\n    branches: ['bercail-lanx?']\n" },
    { "ci.yml": "on:\n  push:\n    branches: ['b\\\\x']\n" },
    { "ci.yml": "on:\n  push:\n    branches: ['é?x']\n" },
    { "ci.yml": "on:\n  push:\n    branches: ['!bercail-land/**', 'main']\n" },
    { "ci.yml": "on: push\n" },
    { "ci.yml": "on:\n  push:\n    branches: [ci/**]\n" },
    { "café.yml": "on:\n  push:\n    branches: [main]\n" },
  ];
  for (const files of trees) {
    sh("git rm -rq --cached --ignore-unmatch .github; rm -rf .github; mkdir -p .github/workflows", f.repo);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(f.repo, ".github/workflows", name), text);
    }
    const tree = sh("git add -A .github && git write-tree", f.repo).trim();
    for (const ref of ["bercail-land/feature/<sha>", "ci/feature", "elsewhere", "b"]) {
      const ran = bash(f.repo, "", "_land_no_push_ci", f.repo, tree, ref, "main");
      const ts = await nativeRan(noPushCi(f.repo, tree, ref, "main"));
      expect(ts.value, `${JSON.stringify(files)} ${ref}`).toBe(Buffer.from(ran.stdout, "latin1").toString("utf8"));
    }
  }
});

// git_backend ROOT in bash, against the port: its answer, its warnings, its status.
const sameBackend = async (root: string, label: string) => {
  const ran = bash(root, "", "git_backend", root);
  const ts = await nativeRan(gitBackend(root));
  expect(
    { stdout: ts.value === 130 ? "" : ts.value, stderr: ts.stderr, status: ts.value === 130 ? 130 : 0 },
    label,
  ).toEqual({ stdout: ran.stdout, stderr: ran.stderr, status: ran.status });
};

posixOnly(
  "the git backend, its warnings and its status are bash's: override, Graphite, Entire, Origin, gh",
  async () => {
    f = fixture();
    const { repo } = f;
    const common = sh("git rev-parse --path-format=absolute --git-common-dir", repo).trim();
    await sameBackend(repo, "plain");
    // Graphite: a config alone, a trunk's metadata, a tracked branch, then the store.
    writeFileSync(
      join(common, ".graphite_repo_config"),
      '{"trunk":"main","trunks":[{"name":"main"},{"name":"sandbox"}]}\n',
    );
    await sameBackend(repo, "config alone");
    sh("git update-ref refs/branch-metadata/sandbox HEAD", repo);
    await sameBackend(repo, "a trunk's metadata");
    for (const config of ['"main"', "[1, 2]", '{"trunk": 5}', '{"trunks": "x"}', '{"trunks": [1]}', "not json"]) {
      writeFileSync(join(common, ".graphite_repo_config"), `${config}\n`);
      await sameBackend(repo, `config ${config}`);
    }
    writeFileSync(join(common, ".graphite_repo_config"), '{"trunk":"main"}\n');
    sh("git update-ref refs/branch-metadata/stack/one HEAD", repo);
    await sameBackend(repo, "a tracked branch");
    sh("git update-ref -d refs/branch-metadata/stack/one && git update-ref -d refs/branch-metadata/sandbox", repo);
    // A trunk's metadata alone is no Graphite: jq drops the config's leading BOM, and a
    // ref name's leading U+FEFF is part of it.
    writeFileSync(join(common, ".graphite_repo_config"), '\uFEFF{"trunk":"main"}\n');
    sh("git update-ref refs/branch-metadata/main HEAD", repo);
    await sameBackend(repo, "a BOM before the config, the trunk's metadata");
    sh("git update-ref -d refs/branch-metadata/main", repo);
    writeFileSync(join(common, ".graphite_repo_config"), '{"trunk":"\uFEFFmain"}\n');
    sh("git update-ref $'refs/branch-metadata/\\xef\\xbb\\xbfmain' HEAD", repo);
    await sameBackend(repo, "a U+FEFF trunk and its metadata");
    // The other way: U+FEFF main's metadata, with main the trunk, is a tracked branch, before Entire.
    writeFileSync(join(common, ".graphite_repo_config"), '{"trunk":"main"}\n');
    sh("git remote add origin entire://aws-us-east-2.entire.io/et/acme/widgets", repo);
    await sameBackend(repo, "U+FEFF main's metadata in an Entire repo");
    sh("git remote remove origin && git update-ref -d $'refs/branch-metadata/\\xef\\xbb\\xbfmain'", repo);
    writeFileSync(join(common, ".graphite_metadata.db"), "");
    vi.stubEnv("HANDOFF_SQLITE3_BIN", join(f.dir, "no-sqlite3"));
    await sameBackend(repo, "no sqlite3");
    vi.stubEnv("HANDOFF_SQLITE3_BIN", undefined);
    if (spawnSync("sqlite3", ["-version"]).status === 0) {
      await sameBackend(repo, "an unknown schema");
      sh(
        `rm -f ${common}/.graphite_metadata.db && sqlite3 ${common}/.graphite_metadata.db "create table branch_metadata (branch_name text primary key, parent_branch_name text); insert into branch_metadata values ('main', null);"`,
        repo,
      );
      await sameBackend(repo, "no parented row");
      sh(`sqlite3 ${common}/.graphite_metadata.db "insert into branch_metadata values ('feat', 'main');"`, repo);
      await sameBackend(repo, "a parented row");
    }
    sh(`rm -f ${common}/.graphite_repo_config ${common}/.graphite_metadata.db`, repo);
    // [git] in config.toml, by the main checkout, ~ expanded, a bad value ignored.
    const config = join(f.dir, "config.toml");
    vi.stubEnv("BERCAIL_CONFIG", config);
    for (const text of [
      `[git] # by main checkout\n"${repo}" = "gt"\n`,
      `[git]\n"${repo}" = "maybe"\n`,
      `["git"]\n"${repo}" = "origin"\n`,
      `[git]\n"${repo}" = entire\n`,
      `[bstack]\n"${repo}" = "gt"\n`,
      `[git]\n"${f.dir}/other" = "gt"\n"${repo}" = "entire"\n`,
      `[git]\n"~/../repo" = "gt"\n`,
      `[git]\n"${repo}" = false\n`,
    ]) {
      writeFileSync(config, text);
      await sameBackend(repo, text);
    }
    vi.stubEnv("BERCAIL_CONFIG", undefined);
    // Entire: a repo hosted there, and a GitHub mirror on it, which stays gh.
    for (const url of [
      "entire://aws-us-east-2.entire.io/et/acme/widgets",
      "entire://aws-us-east-2.entire.io/gh/acme/widgets",
      "https://github.com/acme/widgets.git",
    ]) {
      sh(`git remote remove origin 2>/dev/null || true; git remote add origin ${url}`, repo);
      await sameBackend(repo, url);
    }
    // Origin: a host that may own it, then what its CLI says, or that there is none.
    const bin = join(f.dir, "bin");
    for (const url of [
      "git@origin.cursor.com:acme/widgets.git",
      "https://origin.cursor.com/git/acme/widgets.git",
      "https://origin-staging.cursor.com/acme/widgets",
      "https://ORIGIN.cursor.com/Git/acme/widgets/",
      "https://origin.cursor.com/git/acme",
      "https://github.com/origin.cursor.com/acme/widgets.git",
      "ssh://git@origin.cursor.com:22/acme/widgets",
    ]) {
      sh(`git remote remove origin 2>/dev/null || true; git remote add origin ${url}`, repo);
      for (const answer of [
        'echo \'{"mirrorStatus":"no-mirror"}\'',
        'echo \'{"mirrorStatus":"outbound"}\'',
        'echo \'{"mirrorStatus":"inbound"}\'',
        "echo '{}'",
        "echo nope",
        "echo failed >&2; exit 1",
        "exit 130",
        'kill -INT "$$"',
        'kill -TERM "$$"',
      ]) {
        writeFileSync(join(bin, "origin"), `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
        await sameBackend(repo, `${url}: ${answer}`);
      }
      sh(`rm -f ${bin}/origin`, repo);
      vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
      await sameBackend(repo, `${url}: no origin`);
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    }
  },
);

posixOnly("a handoff line's time is read as jq's fromdateiso8601 reads it", () => {
  const times = [
    "2026-01-01T00:00:01Z",
    "2026-1-1T0:0:1Z",
    "02026-01-01T00:00:01Z",
    " 2026-01-01T00:00:01Z",
    "\t2026-01-01T00:00:01Z",
    "2026- 1-01T00:00:01Z",
    "2026-01-01T 0:00:01Z",
    "2026-01-01T00:00:01 Z",
    "2026-01-01T00:00:01.5Z",
    "2026-01-01T00:00:01",
    "2026-13-01T00:00:01Z",
    "2026-00-01T00:00:01Z",
    "2026-01-00T00:00:01Z",
    "2026-01-32T00:00:01Z",
    "2026-02-30T00:00:01Z",
    "2024-02-29T12:30:45Z",
    "2026-01-01T24:00:00Z",
    "2026-01-01T00:60:00Z",
    "2026-01-01T00:00:60Z",
    "2026-01-01T00:00:61Z",
    "2026-01-01T00:00:62Z",
    "0-01-01T00:00:00Z",
    "1600-03-01T00:00:00Z",
    "1969-12-31T23:59:59Z",
    "9999-12-31T23:59:59Z",
    "+2026-01-01T00:00:01Z",
    "2026-01-01t00:00:01Z",
    "2026-01-01T00:00:01Zx",
    "",
  ];
  const ran = spawnSync("jq", ["-r", '.[] | fromdateiso8601? // "none"'], {
    input: JSON.stringify(times),
    encoding: "utf8",
  });
  const want = ran.stdout.trimEnd().split("\n");
  times.forEach((time, i) => {
    expect(String(fromIso(time) ?? "none"), JSON.stringify(time)).toBe(want[i]);
  });
});
