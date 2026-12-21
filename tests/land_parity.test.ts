// src/land.ts, src/landWait.ts and src/repo.ts's gitBackend against
// lib/land.sh and lib/git-backend.sh while both exist: the push filter output
// for output, the CI branch checks, origin's reading for the full wait, the
// push-CI refusal, the git backend with its warnings and status, the wait's
// latest runs, CI verdict and land event, on fixture repos built with real git.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "@effect/vitest";
import { compact } from "../src/json.ts";
import { branchOk, ciBad, fromIso, landFull, noPushCi, pushFilter } from "../src/land.ts";
import { landCi, landEvent, landGate, landLatest } from "../src/landWait.ts";
import { gitBackend } from "../src/repo.ts";
import type { Fixture } from "./parity_harness.ts";
import { cleanup, fixture, nativeRan, ROOT, sh } from "./parity_harness.ts";

const posixOnly = it.skipIf(process.platform === "win32");

let f: (Fixture & { backend?: ReturnType<typeof startBackend> }) | undefined;
// Work a test started that can outlive it: a timeout ends the test, not its bash or its port
// call. Teardown stops bash at its next case and waits for all of it before the fixture, with
// its stand-ins, goes; a gh still running would otherwise find the next one on PATH.
const running = new Set<Promise<void>>();
const track = <A>(work: Promise<A>): Promise<A> => {
  const settled = work.then(
    () => undefined,
    () => undefined,
  );
  running.add(settled);
  void settled.then(() => running.delete(settled));
  return work;
};
afterEach(async () => {
  // This test's fixture and work, taken before any wait: a teardown past its own timeout
  // still runs, and must never reach the next test's. A fixture whose work never ends stays.
  const [current, work] = [f, [...running]];
  f = undefined;
  current?.backend?.stdin.end();
  running.clear();
  if (current === undefined || !existsSync(current.dir)) {
    return;
  }
  writeFileSync(join(current.dir, "stop"), "");
  await Promise.all(work);
  cleanup(current);
});

const LAND_LIBS =
  'set -o pipefail; source "$0/lib/common.sh"; for n in "${BERCAIL_LIBS[@]}"; do source "$0/lib/$n.sh"; done; source "$0/lib/land.sh"';

// FN ARGS... from lib/land.sh, with the libs bin/bercail loads first, in CWD:
// its stdout, stderr and status. STDIN is its input, as bytes.
const bash = (cwd: string, stdin: Buffer | string, fn: string, ...args: Array<string>) => {
  const ran = spawnSync(
    "bash",
    ["-c", `${LAND_LIBS}; "$@"`, ROOT, fn, ...args],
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

// The fixture changes between cases. One bash waits for each case's PATH and sqlite3.
// Check the status inside and outside the subshell: SIGINT also looks like 130 outside.
const startBackend = ({ dir, repo }: Fixture) => {
  const script = String.raw`exec 3>&1 >&2
    ${LAND_LIBS}
    set +e
    while IFS= read -r -d '' PATH && IFS= read -r -d '' HANDOFF_SQLITE3_BIN; do
      (set -e; trap 'printf "%s " "$?" >&3' EXIT; git_backend "$1") </dev/null >"$2/out" 2>"$2/err"
      printf '%s\n' "$?" >&3
    done`;
  // Bash can warn before it runs the first line of the script.
  const startup = openSync(join(dir, "startup"), "w");
  try {
    const child = spawn("bash", ["-c", script, ROOT, repo, dir], {
      cwd: repo,
      env: { ...process.env, LC_ALL: "C.UTF-8" },
      stdio: ["pipe", "pipe", startup],
    });
    void track(once(child, "close"));
    const stdin = child.stdin!;
    const lines = createInterface({ input: child.stdout! });
    stdin.on("error", () => lines.close());
    return { stdin, statuses: lines[Symbol.asyncIterator]() };
  } finally {
    closeSync(startup);
  }
};

// git_backend ROOT in bash, against the port: its answer, its warnings, its status.
const sameBackend = async (root: string, label: string) => {
  if (f?.repo !== root) throw new Error(`no fixture for ${root}`);
  f.backend ??= startBackend(f);
  const { dir, backend } = f;
  const { stdin, statuses } = backend;
  stdin.write(`${process.env.PATH}\0${process.env.HANDOFF_SQLITE3_BIN ?? ""}\0`);
  const [ran, ts] = await Promise.all([statuses.next(), track(nativeRan(gitBackend(root)))]);
  if (ran.done || stdin.writableEnded) {
    throw new Error(`bash stopped during ${label}`, { cause: stdin.errored });
  }
  expect(readFileSync(join(dir, "startup"), "utf8"), label).toBe("");
  const status = ts.value === 130 ? 130 : 0;
  expect(ran.value, label).toBe(`${status} ${status}`);
  expect({ stdout: ts.value === 130 ? "" : ts.value, stderr: ts.stderr }, label).toEqual({
    stdout: readFileSync(join(dir, "out"), "latin1"),
    stderr: readFileSync(join(dir, "err"), "utf8"),
  });
};

// One test a backend, and one an Origin URL: on a busy CI runner all of them in one test
// passed Vitest's 30 s timeout, where it took 10 s on a desk.
posixOnly("the git backend, its warnings and its status are bash's: plain, then Graphite", async () => {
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
});

posixOnly("the git backend, its warnings and its status are bash's: a [git] override in config.toml", async () => {
  f = fixture();
  const { repo } = f;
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
});

posixOnly("the git backend, its warnings and its status are bash's: Entire, and a GitHub mirror on it", async () => {
  f = fixture();
  const { repo } = f;
  // Entire: a repo hosted there, and a GitHub mirror on it, which stays gh.
  for (const url of [
    "entire://aws-us-east-2.entire.io/et/acme/widgets",
    "entire://aws-us-east-2.entire.io/gh/acme/widgets",
    "https://github.com/acme/widgets.git",
  ]) {
    sh(`git remote remove origin 2>/dev/null || true; git remote add origin ${url}`, repo);
    await sameBackend(repo, url);
  }
});

// Origin: a host that may own it, then what its CLI says, or that there is none.
for (const url of [
  "git@origin.cursor.com:acme/widgets.git",
  "https://origin.cursor.com/git/acme/widgets.git",
  "https://origin-staging.cursor.com/acme/widgets",
  "https://ORIGIN.cursor.com/Git/acme/widgets/",
  "https://origin.cursor.com/git/acme",
  "https://github.com/origin.cursor.com/acme/widgets.git",
  "ssh://git@origin.cursor.com:22/acme/widgets",
]) {
  posixOnly(`the git backend, its warnings and its status are bash's: Origin at ${url}`, async () => {
    f = fixture();
    const { repo } = f;
    const bin = join(f.dir, "bin");
    sh(`git remote add origin ${url}`, repo);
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
  });
}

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

// A generator of the same inputs on every run: mulberry32 from SEED.
const random = (seed: number) => {
  let a = seed;
  return () => {
    a = (a + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
const pickOf =
  (r: () => number) =>
  <const L extends ReadonlyArray<unknown>>(...list: L): L[number] =>
    list[Math.floor(r() * list.length)];

const SHA = "0123456789abcdef0123456789abcdef01234567";

// gh as the wait asks it, answering case $CASE from $CASES/$CASE.<kind> (and its
// .err and .rc), its argv logged to $CASES/$CASE.$WHO.log. An api call with no
// answer fails.
const CASE_GH = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$CASES/$CASE.$WHO.log"
case "$*" in
  "api "*actions/runs*) k=runs ;;
  "api "*check-suites*) k=suites ;;
  "workflow list"*) k=workflows ;;
  "run list"*"--workflow ci.yml"*) k=ciyml ;;
  "run list"*"--event push"*) k=push ;;
  "run list"*"--event pull_request"*) k=pull_request ;;
  *) exit 1 ;;
esac
f="$CASES/$CASE.$k"
[[ -e "$f" || "$k" != runs && "$k" != suites ]] || exit 1
[[ ! -e "$f.err" ]] || cat "$f.err" >&2
[[ ! -e "$f" ]] || cat "$f"
rc=0
[[ ! -e "$f.rc" ]] || read -r rc <"$f.rc"
exit "$rc"
`;

// Each of CASES (kind -> text, and kind.rc, kind.err) written under DIR as case i.
const writeCases = (dir: string, cases: ReadonlyArray<Readonly<Record<string, string>>>) => {
  mkdirSync(dir, { recursive: true });
  cases.forEach((files, i) => {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, `${i}.${name}`), text);
    }
  });
};

// SCRIPT for each case 0..N-1, with lib/land.sh and the libs bin/bercail loads,
// CASE set to the case and ARGS as $@, in the fixture's repo with VARS over the
// environment: each case's stdout, then "status N" on a line where SCRIPT
// returned N, not 0. The cases run in a few bash processes side by side, each a
// run of them, so a busy machine's cores share the work, or IN_ORDER in one.
// Each stops before its next case once teardown writes the fixture's stop file.
const bashEach = (
  fixture: Fixture,
  n: number,
  run: { vars?: Readonly<Record<string, string>>; inOrder?: boolean },
  script: string,
  ...args: Array<string>
) => {
  const { vars = {}, inOrder = false } = run;
  const shards = inOrder ? 1 : Math.min(4, availableParallelism(), n);
  const runs = Array.from({ length: shards }, (_, k) => {
    const [from, to] = [Math.floor((n * k) / shards), Math.floor((n * (k + 1)) / shards)];
    const done = new Promise<string>((resolve, reject) => {
      const child = spawn(
        "bash",
        [
          "-c",
          String.raw`${LAND_LIBS}
          script="$1" from="$2" to="$3" stop="$4"; shift 4
          for ((i = from; i < to; i++)); do [[ ! -e "$stop" ]] || break; export CASE=$i; eval "$script" || printf 'status %s\n' "$?"; printf '\x1e\n'; done`,
          ROOT,
          script,
          String(from),
          String(to),
          join(fixture.dir, "stop"),
          ...args,
        ],
        { cwd: fixture.repo, env: { ...process.env, ...vars } },
      );
      const out: Array<Buffer> = [];
      const err: Array<Buffer> = [];
      child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
      child.on("error", reject);
      child.on("close", (status) =>
        status === 0
          ? resolve(Buffer.concat(out).toString("utf8"))
          : reject(new Error(`bash exited ${status}: ${Buffer.concat(err).toString("utf8")}`)),
      );
    });
    return track(done);
  });
  const all = Promise.all(runs).then((outs) => outs.flatMap((out) => out.split("\x1e\n").slice(0, -1)));
  // Awaited later, after the port's cases: a failure before then is the test's, not an unhandled one.
  all.catch(() => undefined);
  return all;
};

// One of gh api's answers for the latest runs and a commit's suites, mostly
// whole, sometimes cut, joined, or of another shape. OBJECT names the list
// given as an object, which the port refuses: the runs', or the suites'.
const latestCase = (r: () => number) => {
  const pick = pickOf(r);
  const runs: Array<Record<string, unknown>> = [];
  for (let i = 0; i < Math.floor(r() * 6); i++) {
    const run: Record<string, unknown> = {
      id: pick(1, 2, 3, 4, 5, "3"),
      run_attempt: pick(1, 2),
      workflow_id: pick(10, 11, "10"),
      name: pick("CI", "Lint", "Déploiement"),
      html_url: `https://github.com/o/r/actions/runs/${i}`,
      head_sha: r() < 0.85 ? SHA : "f".repeat(40),
      head_branch: r() < 0.85 ? "feature" : pick("other", "feature "),
      event: pick("push", "pull_request"),
      status: pick("completed", "completed", "in_progress"),
      conclusion: pick("success", "success", "failure", null),
      check_suite_id: pick(100 + i, 100 + i, 100 + i, 100, `${100 + i}`, "é", "\u{1F600}", "\uFF61", null),
    };
    if (r() < 0.05) {
      delete run[pick("check_suite_id", "status", "head_branch")];
    }
    runs.push(run);
  }
  const suites: Array<unknown> = runs
    .filter((run) => run.head_sha === SHA && r() < 0.93)
    .map((run) => ({
      id: r() < 0.9 ? run.check_suite_id : 999,
      app: { slug: r() < 0.93 ? "github-actions" : "dependabot" },
      head_branch: r() < 0.93 ? run.head_branch : "other",
      status: r() < 0.93 ? run.status : "queued",
      conclusion: r() < 0.93 ? run.conclusion : "failure",
    }));
  if (r() < 0.1) {
    suites.push({ id: 555, app: { slug: "github-actions" }, head_branch: "feature", status: "completed" });
  }
  if (r() < 0.05) {
    suites.push(pick(null, 5, { app: 5 }, { app: null }));
  }
  let object: "workflow_runs" | "check_suites" | undefined;
  let runsDoc: unknown = { total_count: runs.length, workflow_runs: runs };
  let suitesDoc: unknown = {
    total_count: r() < 0.9 ? suites.length : pick(suites.length + 1, `${suites.length}`, null),
    check_suites: suites,
  };
  if (r() < 0.1) {
    runsDoc = pick(
      null,
      [],
      { workflow_runs: null },
      { workflow_runs: Object.fromEntries(runs.map((run, i) => [`r${i}`, run])) },
      { workflow_runs: [null, 5] },
      7,
    );
  }
  if (r() < 0.1) {
    suitesDoc = pick(
      null,
      [],
      { total_count: 0, check_suites: {} },
      { total_count: 2, check_suites: "ab" },
      { total_count: 1, check_suites: true },
      { total_count: 2, check_suites: -2 },
      {},
    );
  }
  const isObject = (doc: unknown, key: string) => {
    const list = doc !== null && typeof doc === "object" ? (doc as Record<string, unknown>)[key] : undefined;
    return list !== null && typeof list === "object" && !Array.isArray(list);
  };
  // The runs are read first: an object there decides before the suites are asked.
  object = isObject(runsDoc, "workflow_runs")
    ? "workflow_runs"
    : isObject(suitesDoc, "check_suites")
      ? "check_suites"
      : undefined;
  const text = (doc: unknown) =>
    pick(
      `${JSON.stringify(doc)}\n`,
      `${JSON.stringify(doc)}\n`,
      `${JSON.stringify(doc, null, 2)}\n`,
      JSON.stringify(doc),
      `\uFEFF${JSON.stringify(doc)}\n`,
    );
  const files: Record<string, string> = { runs: text(runsDoc), suites: text(suitesDoc) };
  const text0 = { ...files };
  if (r() < 0.08) {
    const kind = pick("runs", "suites");
    files[kind] = pick("", "\n", `${files[kind]} {}`, (files[kind] ?? "").slice(0, -3), "null null", "[1] [2]\n");
  }
  if (r() < 0.05) {
    files[`${pick("runs", "suites")}.rc`] = pick("1", "143");
  }
  // CLEAN: each answer whole, so the port reaches the object.
  return {
    files,
    object,
    clean: Object.keys(files).length === 2 && files.runs === text0.runs && files.suites === text0.suites,
  };
};

posixOnly(
  "the latest runs read from gh api are bash's _land_latest's, on 300 generated answers",
  async ({ signal }) => {
    f = fixture();
    const cases = join(f.dir, "cases");
    writeFileSync(join(f.dir, "bin/gh"), CASE_GH, { mode: 0o755 });
    const r = random(46);
    const all = Array.from({ length: 300 }, () => latestCase(r));
    writeCases(
      cases,
      all.map((one) => one.files),
    );
    // bash's runs and the port's side by side; each case's answers are its own files.
    const bash = bashEach(f, all.length, { vars: { CASES: cases, WHO: "bash" } }, '_land_latest "$@"', SHA, "feature");
    const ts = [];
    for (const i of all.keys()) {
      signal.throwIfAborted();
      ts.push(
        (await track(nativeRan(landLatest(f.repo, SHA, "feature", ""), { CASES: cases, CASE: String(i), WHO: "ts" })))
          .value,
      );
    }
    const want = await bash;
    let objects = 0;
    for (const [i, { files, object, clean }] of all.entries()) {
      const got = ts[i];
      // Status 2 is bash's answer that could not be read whole, the port's note.
      const text =
        got === undefined
          ? ""
          : "note" in got
            ? got.note === "gh api's answer could not be read whole"
              ? "status 2\n"
              : got.note
            : `${compact(got)}\n`;
      const label = `case ${i}: ${JSON.stringify(files)}`;
      const log = (who: string) =>
        existsSync(join(cases, `${i}.${who}.log`)) ? readFileSync(join(cases, `${i}.${who}.log`), "utf8") : "";
      // A list given as an object is the port's own refusal, wherever it reads one: bash read it in input order.
      const refused = object === undefined ? undefined : `gh api gave ${object} as an object, not a list`;
      if (refused !== undefined && (clean || text === refused)) {
        expect(text, label).toBe(refused);
        expect(log("bash").startsWith(log("ts")), `${label}: gh's argv`).toBe(true);
        objects++;
        continue;
      }
      expect(text, label).toBe(want[i]);
      expect(log("ts"), `${label}: gh's argv`).toBe(log("bash"));
    }
    // The generator reaches each answer: the runs, none, none read whole, and a list as an object.
    expect(want.filter((line) => line.startsWith("[")).length).toBeGreaterThan(30);
    expect(want.filter((line) => line === "").length).toBeGreaterThan(30);
    expect(want.filter((line) => line === "status 2\n").length).toBeGreaterThan(5);
    expect(objects).toBeGreaterThan(3);
  },
);

posixOnly(
  "the card's CI gate is never green on a gh api answer it cannot read whole: the filtered search's older green run does not decide",
  async ({ signal }) => {
    f = fixture();
    const cases = join(f.dir, "cases");
    vi.stubEnv("CASES", cases);
    writeFileSync(join(f.dir, "bin/gh"), CASE_GH, { mode: 0o755 });
    // The latest runs: run 7 of workflow 5, red, in red suite 1. The filtered search: an older green run 6.
    const run = {
      id: 7,
      run_attempt: 1,
      workflow_id: 5,
      name: "CI",
      html_url: "u7",
      head_sha: SHA,
      head_branch: "feature",
      event: "push",
      status: "completed",
      conclusion: "failure",
      check_suite_id: 1,
    };
    const runs = `${JSON.stringify({ workflow_runs: [run] })}\n`;
    const suites =
      '{"total_count":1,"check_suites":[{"id":1,"app":{"slug":"github-actions"},"head_branch":"feature","status":"completed","conclusion":"failure"}]}\n';
    const push = `[{"databaseId":6,"attempt":1,"workflowDatabaseId":5,"headSha":"${SHA}","headBranch":"feature","status":"completed","conclusion":"success"}]\n`;
    const deep = `"unused":${"[".repeat(3200)}0${"]".repeat(3200)},`;
    const failed = '{"passed":0,"total":1,"state":"failed","why":".github/workflows/ci.yml failure"}\n';
    const unread = '{"state":"pending","passed":0,"total":0,"why":"gh api\'s answer could not be read whole"}\n';
    const noList = '{"state":"pending","passed":0,"total":0,"why":"gh run list printed no list of runs"}\n';
    const green = '{"passed":1,"total":1,"state":"green"}\n';
    // DOC, one line, padded with spaces to 8,192 bytes with its line break.
    const padded = (doc: string) => `${doc.replace(/\n$/, "").padEnd(8191, " ")}\n`;
    // The run's and its suite's conclusion, the filtered search's red.
    const concluded = (conclusion: string) => ({
      runs: runs.replace('"failure"', `"${conclusion}"`),
      suites: suites.replace('"failure"', `"${conclusion}"`),
      push: push.replace('"success"', '"failure"'),
    });
    const all: ReadonlyArray<readonly [string, Record<string, string>, string]> = [
      ["one document each", { runs, suites, push }, failed],
      // No latest runs (gh api fails): the filtered search's list decides, one document or none.
      ["the filtered search's green list", { push }, green],
      ["the filtered search's green list, then {}", { push: `${push}\n{}\n` }, noList],
      ["the filtered search's green list, then a red document", { push: `${push}${runs}` }, noList],
      // A raw NUL, which $(...) would drop: no answer. An escaped one is read.
      ["a run and suite concluded suc NUL cess", concluded("suc\0cess"), unread],
      [
        "a run and suite concluded suc\\u0000cess",
        concluded(String.raw`suc\u0000cess`),
        '{"passed":0,"total":1,"state":"failed","why":".github/workflows/ci.yml suc\\u0000cess"}\n',
      ],
      ["the filtered search's run concluded suc NUL cess", { push: push.replace('"success"', '"suc\0cess"') }, noList],
      ["the filtered search's green list with a NUL on stderr", { push, "push.err": "\0" }, noList],
      ["a second document after the suites", { runs, suites: `${suites}\n{}\n`, push }, unread],
      ["a second document after the runs", { runs: `${runs}\n{}\n`, suites, push }, unread],
      ["no suites", { runs, suites: "", push }, unread],
      ["a member nested 3,200 deep, which jq reads", { runs: runs.replace("[{", `[{${deep}`), suites, push }, failed],
      // Read whole, but not every run of the commit: the filtered search decides.
      [
        "a suite more than listed",
        { runs, suites: suites.replace('"total_count":1', '"total_count":2'), push },
        '{"passed":1,"total":1,"state":"green"}\n',
      ],
      // An answer bercail could not keep whole, though gh gave it whole: no temporary file, or a
      // write to it that failed after a prefix, gh's whole answer read or cut short. Never gh's
      // failure, so never the filtered search's older green run.
      ["no temporary file for gh's answer", { runs, suites, push, mktempfail: "" }, unread],
      [
        "the runs' answer cut short in its file, gh writing on",
        { runs, suites, push, catfail: "workflow_runs" },
        unread,
      ],
      // The file stops taking gh's answer, and gh, writing on, dies of SIGPIPE (141): gh's
      // failure to bash's old reading, so the filtered search's older green run decided.
      [
        "the runs' answer cut short in its file, gh killed by SIGPIPE",
        { runs, suites, push, catpipe: "", "runs.rc": "141" },
        unread,
      ],
      [
        "the filtered list cut short in its file",
        { push, catfail: "databaseId" },
        '{"state":"pending","passed":0,"total":0,"why":"gh run list failed: bercail could not keep gh\'s answer"}\n',
      ],
      // Kept whole, then read back short: a green document padded to 8,192 bytes, then a red
      // one. The prefix the failed read gives is a whole green answer, so only the read's
      // status tells it from gh's.
      [
        "a green runs answer then a red one, read back short",
        {
          runs: `${padded(runs.replaceAll('"failure"', '"success"'))}${runs}`,
          suites: suites.replace('"failure"', '"success"'),
          push,
          trcut: "",
        },
        unread,
      ],
      [
        "a green filtered list then a red one, read back short",
        { push: `${padded(push)}${push.replace('"success"', '"failure"')}`, trcut: "" },
        '{"state":"pending","passed":0,"total":0,"why":"gh run list failed: bercail could not keep gh\'s answer"}\n',
      ],
      // One document each, read whole, and jq cannot join them (killed, as on no memory): no
      // verdict, never the filtered search, which jq's own shape error (5) leaves to decide.
      ["the join of one document each killed", { runs, suites, push, jqkill: "" }, unread],
    ];
    writeCases(
      cases,
      all.map(([, files]) => files),
    );
    // cat and mktemp as _land_gh runs them (cat with no file, mktemp with no word), failing where
    // the case says: cat keeps a prefix of an answer holding CATFAIL, then fails, having read
    // gh's output to its end; with CATPIPE it stops after a prefix of the first answer, unread
    // past it, once; MKTEMPFAIL fails the first mktemp only. Every other call is the real one,
    // so the filtered search's green list is there to be read where bash fell back on it.
    const real = (tool: string) => spawnSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
    writeFileSync(
      join(f.dir, "bin/cat"),
      `#!/usr/bin/env bash
m="$CASES/$CASE.catfail"
if (($# == 0)) && [[ -e "$CASES/$CASE.catpipe" ]]; then rm -f "$CASES/$CASE.catpipe"; head -c 40; exit 1; fi
if (($# == 0)) && [[ -e "$m" ]]; then
  data="$(${real("cat")})"
  if grep -qF -- "$(<"$m")" <<<"$data"; then printf '%s' "\${data:0:40}"; exit 1; fi
  printf '%s' "$data"; exit 0
fi
exec ${real("cat")} "$@"
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(f.dir, "bin/mktemp"),
      `#!/bin/sh
if [ $# -eq 0 ] && [ -e "$CASES/$CASE.mktempfail" ]; then rm -f "$CASES/$CASE.mktempfail"; exit 1; fi
exec ${real("mktemp")} "$@"
`,
      { mode: 0o755 },
    );
    // tr reading a kept answer back (tr -d with a file on stdin): with TRCUT, its second such
    // read of a non-empty answer gives the first 8,192 bytes and fails, once. jq, with JQKILL,
    // is killed (SIGKILL) on _land_latest's join (jq -sc --arg sha), as on running out of memory.
    // Never a signal that dumps core (ABRT, XFSZ, SEGV, QUIT): the host reports each as a crash.
    writeFileSync(
      join(f.dir, "bin/tr"),
      `#!/usr/bin/env bash\nm="$CASES/$CASE.trcut"\nif [[ -e "$m" && "$1" == -d && -s /dev/stdin ]]; then\n  if [[ -e "$m.seen" ]]; then rm -f "$m" "$m.seen"; head -c 8192; exit 1; fi\n  : >"$m.seen"\nfi\nexec ${real("tr")} "$@"\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(f.dir, "bin/jq"),
      `#!/usr/bin/env bash\nif [[ -e "$CASES/$CASE.jqkill" && "$1" == -sc && "$2" == --arg && "$3" == sha ]]; then kill -KILL "$$"; fi\nexec ${real("jq")} "$@"\n`,
      { mode: 0o755 },
    );
    const got = await bashEach(
      f,
      all.length,
      {},
      '_land_gate "$@"',
      "github.com/o/r",
      SHA,
      "feature",
      '[{"id":5,"path":".github/workflows/ci.yml"}]',
    );
    for (const [i, [label, files, want]] of all.entries()) {
      expect(got[i], label).toBe(want);
      // Only bash copies through files and pipes into jq. Both gates read the same gh answers.
      if (Object.keys(files).every((key) => ["runs", "suites", "push", "push.err"].includes(key))) {
        signal.throwIfAborted();
        const gate = landGate("github.com/o/r", SHA, "feature", [{ id: 5, path: ".github/workflows/ci.yml" }]);
        const ran = await track(nativeRan(gate, { CASES: cases, CASE: String(i), WHO: "ts" }));
        // The reviver can hit Node's stack limit before jq's. It must not fall back to green.
        if (files.runs?.includes(deep) && ran.value.state === "pending") {
          expect(ran.value, label).toEqual(JSON.parse(unread));
        } else {
          expect(ran.value, label).toEqual(JSON.parse(want));
        }
      }
    }
  },
);

posixOnly(
  "the writer that keeps gh's answer ignores SIGXFSZ, so a file-size limit fails its write, never dumps core",
  () => {
    f = fixture();
    // No limit is set and no signal sent: the writer, a cat with no word, records how its shell
    // inherited SIGXFSZ (trap -p shows an inherited ignore, and nothing for the default), then is
    // the real cat. No /proc and no signal number, so it holds on macOS too.
    const real = spawnSync("sh", ["-c", "command -v cat"], { encoding: "utf8" }).stdout.trim();
    const seen = join(f.dir, "xfsz");
    writeFileSync(join(f.dir, "bin/gh"), "#!/bin/sh\nprintf '{}'\n", { mode: 0o755 });
    writeFileSync(
      join(f.dir, "bin/cat"),
      `#!/usr/bin/env bash\nif (($# == 0)); then\n  t=$(trap -p XFSZ)\n  echo "\${t:-default}" >>"${seen}"\nfi\nexec ${real} "$@"\n`,
      { mode: 0o755 },
    );
    for (const both of ["both", "out"]) {
      const ran = bash(f.repo, "", "_land_gh", both, "api", "x");
      expect([ran.stdout, ran.status], both).toEqual(["{}", 0]);
    }
    expect(readFileSync(seen, "utf8")).toBe("trap -- '' SIGXFSZ\ntrap -- '' SIGXFSZ\n");
  },
);

// One of the answers _land_ci reads: the filtered search's lists by event, or
// the latest runs and their suites, then ci.yml's runs or the workflows.
const ciCase = (r: () => number) => {
  const pick = pickOf(r);
  // A third of the cases have only green runs, so ready, and the ci.yml check after it, come up often.
  const green = r() < 0.35;
  const table = () =>
    Array.from({ length: Math.floor(r() * 5) }, (_, i) => ({
      databaseId: pick(1, 2, 3, 4, i + 1),
      attempt: pick(1, 1, 2),
      workflowDatabaseId: pick(10, 11, 12, "10"),
      name: pick("CI", "Lint", "Deps"),
      status: green ? "completed" : pick("completed", "completed", "completed", "in_progress", "queued"),
      conclusion: green
        ? pick("success", "success", "skipped")
        : pick("success", "success", "failure", "cancelled", "skipped", "neutral", null, ""),
      url: `https://github.com/o/r/actions/runs/${i}`,
    }));
  const answer = (doc: unknown, odd = 0.05) =>
    r() < 0.06
      ? { rc: pick("1", "4", "143"), err: pick("HTTP 502\nretry later\n", "boom") }
      : r() < odd
        ? { text: pick('{"a":1}\n', "[null]\n", "[5]\n", "[1] [2]\n", "[", "") }
        : { text: `${JSON.stringify(doc)}\n` };
  const files: Record<string, string> = {};
  const put = (kind: string, doc: unknown, odd?: number) => {
    const one = answer(doc, odd);
    if (one.text !== undefined) {
      files[kind] = one.text;
    }
    if (one.rc !== undefined) {
      files[`${kind}.rc`] = one.rc;
      files[`${kind}.err`] = one.err;
    }
  };
  const push = table();
  const pr = table();
  const latest = r() < 0.35;
  if (latest) {
    const runs = [
      ...push.map((run) => ({ ...run, event: "push" })),
      ...pr.map((run) => ({ ...run, event: "pull_request" })),
    ].map((run, i) => ({
      id: run.databaseId,
      run_attempt: run.attempt,
      workflow_id: run.workflowDatabaseId,
      name: run.name,
      html_url: run.url,
      head_sha: SHA,
      head_branch: "feature",
      event: run.event,
      status: run.status,
      conclusion: run.conclusion,
      check_suite_id: 500 + i,
    }));
    files.runs = `${JSON.stringify({ workflow_runs: runs })}\n`;
    files.suites = `${JSON.stringify({
      total_count: runs.length,
      check_suites: runs.map((run) => ({
        id: run.check_suite_id,
        app: { slug: "github-actions" },
        head_branch: "feature",
        status: run.status,
        conclusion: run.conclusion,
      })),
    })}\n`;
    put("workflows", [
      { id: pick(10, 11, 12), path: ".github/workflows/ci.yml" },
      { id: 13, path: ".github/workflows/lint.yml" },
    ]);
  }
  put("push", push);
  put("pull_request", pr);
  put(
    "ciyml",
    table().map((run) => ({
      databaseId: run.databaseId,
      attempt: run.attempt,
      headSha: r() < 0.85 ? SHA : "f".repeat(40),
      headBranch: r() < 0.85 ? "feature" : "other",
      status: pick(run.status, run.status, "in_progress"),
      conclusion: run.conclusion,
    })),
    0.2,
  );
  return { files, pr: r() < 0.5, repo: r() < 0.4 ? "github.com/simoncrypta/bercail" : "" };
};

posixOnly("_land_ci's verdict, note and gh calls are bash's, on 160 generated run tables", async ({ signal }) => {
  f = fixture();
  const cases = join(f.dir, "cases");
  writeFileSync(join(f.dir, "bin/gh"), CASE_GH, { mode: 0o755 });
  const r = random(146);
  const all = Array.from({ length: 160 }, () => ciCase(r));
  writeCases(
    cases,
    all.map((one) => one.files),
  );
  // bash's loop takes each case's repo and pr from its own files.
  all.forEach((one, i) => {
    writeFileSync(join(cases, `${i}.args`), `${one.repo}\n${one.pr ? "1" : ""}\n`);
  });
  // bash's runs and the port's side by side; each case's answers are its own files.
  const bash = bashEach(
    f,
    all.length,
    { vars: { CASES: cases, WHO: "bash" } },
    '{ read -r repo; read -r pr; } <"$CASES/$CASE.args"; _land_ci "$PWD" "$1" feature "$repo" "$pr"',
    SHA,
  );
  const ts = [];
  for (const [i, one] of all.entries()) {
    signal.throwIfAborted();
    ts.push(
      await track(
        nativeRan(landCi(f.repo, SHA, "feature", one.repo, one.pr), { CASES: cases, CASE: String(i), WHO: "ts" }),
      ),
    );
  }
  const want = await bash;
  const seen = new Set<string>();
  for (const [i, one] of all.entries()) {
    const got = ts[i]!;
    const label = `case ${i}: ${JSON.stringify(one)}`;
    expect(`${compact(got.value)}\n`, label).toBe(want[i]);
    expect(got.stderr, label).toBe("");
    const log = (who: string) =>
      existsSync(join(cases, `${i}.${who}.log`)) ? readFileSync(join(cases, `${i}.${who}.log`), "utf8") : "";
    expect(log("ts"), `${label}: gh's argv`).toBe(log("bash"));
    seen.add(`${got.value.status}${got.value.note === undefined ? "" : `: ${got.value.note.replace(/:.*$/, "")}`}`);
  }
  // The generator reaches each verdict and these notes; tests/land_wait*.test.ts pin the others.
  expect([...seen].sort()).toEqual(
    expect.arrayContaining([
      "failed",
      "ready",
      "pending: CI still running",
      "pending: gh run list failed",
      "pending: gh run list printed no list of runs",
      "pending: no CI run for it yet",
      "pending: no ci.yml run for it yet",
      "pending: ci.yml still running",
      "pending: gh run list --workflow ci.yml printed no list of runs",
    ]),
  );
});

posixOnly("the land event for each verdict is bash's _land_event's, but for its time", async ({ signal }) => {
  f = fixture();
  const { repo } = f;
  sh("git checkout -qb feature && git commit -q --allow-empty -m change", repo);
  const sha = sh("git rev-parse HEAD", repo).trim();
  const AT = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g;
  const runs = [
    { name: "CI", conclusion: "success", url: "u1" },
    { name: "Lint", conclusion: null, url: "u2" },
    { name: null, conclusion: "failure", url: null },
    { name: { a: 1 }, conclusion: false, url: "u4" },
    { name: "Déploiement \u007f", conclusion: "cancelled", url: "u5" },
  ];
  const cis = [
    { status: "ready", runs: [runs[0]] },
    { status: "ready", runs: [] },
    { status: "failed", runs },
    { status: "failed", runs: [runs[1]] },
    { status: "timeout", runs: [], note: "no CI run for it yet: is the branch pushed to origin, with its PR open?" },
    { status: "timeout", runs: [runs[0]], note: "gh run list failed: HTTP 502 \uFEFFretry" },
    { status: "timeout", runs: [] },
    { status: "pending", runs: [] },
  ];
  const handoffs = [
    "",
    `${JSON.stringify({ path: repo, issue: "job-1", issue_title: 'Fix "it"' })}\n`,
    `${JSON.stringify({ path: repo, issue: 7, issue_title: false })}\n${JSON.stringify({ path: "/x", issue: "other" })}\n`,
    `${JSON.stringify({ path: repo, issue: "job-2" })}\n5\n${JSON.stringify({ path: repo, issue: "after" })}\n`,
  ];
  // Each event in the loops' order, with its handoff record and branch head: bash's in one
  // process, then the port's. A moved branch is at one later commit, made once, for both.
  const later = sh('git commit-tree -p HEAD -m later "HEAD^{tree}"', repo).trim();
  const each: Array<{ label: string; handoff: string; ci: (typeof cis)[number]; ref: string; moved: boolean }> = [];
  for (const [h, handoff] of handoffs.entries()) {
    for (const ci of cis) {
      for (const ref of ["feature", `bercail-land/feature/${sha}`, "feature-restacked"]) {
        for (const moved of [false, true]) {
          if (!moved || (h === 0 && ci.status === "ready")) {
            each.push({
              label: `${JSON.stringify(ci)} on ${ref}, handoff ${h}${moved ? ", moved" : ""}`,
              handoff,
              ci,
              ref,
              moved,
            });
          }
        }
      }
    }
  }
  const cases = join(f.dir, "cases");
  writeCases(
    cases,
    each.map((one) => ({
      handoff: one.handoff,
      ci: JSON.stringify(one.ci),
      ref: one.ref,
      head: one.moved ? later : sha,
    })),
  );
  const state = join(f.home, ".local/state/bercail");
  mkdirSync(state, { recursive: true });
  const want = await bashEach(
    f,
    each.length,
    { vars: { CASES: cases, LC_ALL: "C.UTF-8" }, inOrder: true },
    String.raw`cp "$CASES/$CASE.handoff" "$XDG_STATE_HOME/bercail/handoffs.jsonl"
    git update-ref refs/heads/feature "$(<"$CASES/$CASE.head")"
    _land_event "$PWD" "$1" feature "$(<"$CASES/$CASE.ci")" 120 "$(<"$CASES/$CASE.ref")"`,
    sha,
  );
  let head = later;
  for (const [k, { label, handoff, ci, ref, moved }] of each.entries()) {
    signal.throwIfAborted();
    writeFileSync(join(state, "handoffs.jsonl"), handoff);
    if (head !== (moved ? later : sha)) {
      head = moved ? later : sha;
      sh(`git update-ref refs/heads/feature ${head}`, repo);
    }
    const ts = await track(nativeRan(landEvent(repo, sha, "feature", ci as never, "120", ref)));
    expect(`${compact(ts.value)}\n`.replace(AT, "AT"), label).toBe(want[k]?.replace(AT, "AT"));
  }
});

posixOnly(
  "notify_desk_info's result is null unless handoff-result.json holds one JSON value whose fields jq reads",
  () => {
    f = fixture();
    const { repo } = f;
    mkdirSync(join(repo, ".bercail"), { recursive: true });
    for (const [text, want] of [
      ["", null],
      ["{} {}", null],
      ["5 {}", null],
      ['{"status":"done"} 5', null],
      ["5", null],
      ['{"status":"done","summary":"ok"}', { status: "done", summary: "ok", session_id: null }],
    ] as const) {
      writeFileSync(join(repo, ".bercail/handoff-result.json"), `${text}\n`);
      const ran = bash(repo, "", "notify_desk_info", repo, "");
      expect(ran.status, `${text}: ${ran.stderr}`).toBe(0);
      expect(JSON.parse(ran.stdout).result, text).toEqual(want);
    }
  },
);
