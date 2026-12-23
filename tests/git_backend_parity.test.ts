// src/repo.ts's gitBackend against lib/git-backend.sh's git_backend while both
// exist: its answer, its warnings and its status, on fixture repos built with real git.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "@effect/vitest";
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

// The fixture changes between cases. One bash waits for each case's PATH and sqlite3.
// Check the status inside and outside the subshell: SIGINT also looks like 130 outside.
const startBackend = ({ dir, repo }: Fixture) => {
  const script = String.raw`exec 3>&1 >&2
    set -o pipefail; source "$0/lib/git-backend.sh"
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
