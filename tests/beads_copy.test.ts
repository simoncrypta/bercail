// bercail beads-copy: the push to one private repo, and a finding for each copy
// that is behind. Stand-ins for bd, dolt and gh, and a git that keeps GitHub in
// this test's folder; nothing real is read or pushed.
import { mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext } from "vite-plus/test";
import { isolateCli, ROOT, writeJson } from "./shell.ts";

const HEAD = "2026-12-26T12:00:00Z";
const OURS = "0".repeat(32);
const THEIRS = "1".repeat(32);

function beads(ctx: TestContext) {
  const { dir, home, env, stub, run, need, needCompiled } = isolateCli(ctx);
  need(ctx, "git");
  needCompiled(ctx);
  const repo = join(dir, "r");
  const manifest = join(repo, ".beads/backup/manifest");
  mkdirSync(join(repo, ".beads/backup"), { recursive: true });
  writeFileSync(join(repo, ".beads/metadata.json"), "{}");
  writeFileSync(manifest, "");
  const saved = (at: string) => utimesSync(manifest, new Date(at), new Date(at));
  saved("2026-12-26T11:50:00Z");
  const sh = (script: string) => {
    const { status, output } = run(["sh", "-ec", script]);
    expect(status, output).toBe(0);
    return output.trim();
  };
  const realGit = sh("command -v git");
  const github = (nameWithOwner: string, visibility: string) =>
    writeJson(join(dir, "gh.json"), { nameWithOwner, visibility });
  github("t/beads", "PRIVATE");
  // The last commit of each branch in the copy that GitHub has.
  const theirs = (...hashes: string[]) =>
    writeJson(join(dir, "theirs.json"), { rows: hashes.map((hash) => ({ hash })) });
  theirs(OURS);
  Object.assign(env, { FAKE: dir, OURS, REAL_GIT: realGit });
  // commit REPO: a new commit on its refs/dolt/data.
  writeFileSync(
    join(dir, "commit"),
    `ref=refs/dolt/data
old="$("$REAL_GIT" --git-dir="$1" rev-parse -q --verify $ref)"
tree="$("$REAL_GIT" --git-dir="$1" hash-object -w -t tree /dev/null)"
new="$(GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a@a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a@a \\
  "$REAL_GIT" --git-dir="$1" commit-tree "$tree" \${old:+-p "$old"} -m "$2")"
"$REAL_GIT" --git-dir="$1" update-ref $ref "$new"
`,
  );
  const hub = join(dir, "hub/beads.git");
  const evil = join(dir, "evil.git");
  sh(`for r in '${hub}' '${evil}'; do "$REAL_GIT" init -q --bare "$r"; sh '${dir}/commit' "$r" start
    "$REAL_GIT" --git-dir="$r" update-ref refs/heads/main refs/dolt/data; "$REAL_GIT" --git-dir="$r" update-ref -d refs/dolt/data; done`);
  const pushed = (at = hub) =>
    sh(`"$REAL_GIT" --git-dir='${at}' log --format=%s refs/dolt/data 2>/dev/null || :`)
      .split("\n")
      .filter((line) => line !== "");
  stub(
    "bd",
    `case "$*" in
  *" --json --sandbox") ;; *) echo "unexpected bd $*" >&2; exit 9 ;;
esac
[ -z "$NO_SERVER" ] || { echo '{"error":"no server"}'; echo "a hint" >&2; exit 1; }
case "$2" in
  "select date as last from dolt_log limit 1")
    if [ "$3" != --readonly ]; then touch "$FAKE/maintenance"; fi
    echo '[{"last":"${HEAD}"}]' ;;
  "call dolt_backup('sync-url', 'git+file://"*"')") sh "$FAKE/commit" "$FAKE/evil.git" leaked; exit 1 ;;
  "call dolt_backup('sync-url', 'file://"*"')")
    [ -z "$COPY_FAILS" ] || { echo '{"error":"open /gone/x: no such file"}'; exit 1; }
    [ -z "$GOES_PUBLIC" ] || echo '{"nameWithOwner":"t/beads","visibility":"PUBLIC"}' >"$FAKE/gh.json"
    path="\${2#*file://}"
    mkdir "\${path%"')"}" || exit 1
    echo '[{"status":0}]' ;;
  *) echo "unexpected bd $*" >&2; exit 9 ;;
esac`,
  );
  stub(
    "dolt",
    `set -e
[ "$GIT_ALLOW_PROTOCOL:$GIT_CONFIG_GLOBAL:$GIT_CONFIG_NOSYSTEM" = file:/dev/null:1 ]
case "$1 $2" in
  "backup restore") [ -d "\${3#file://}" ]; mkdir "$4" ;;
  "backup sync-url")
    [ -z "$CONVERSION_FAILS" ] || { echo 'error: conversion failed' >&2; exit 1; }
    sh "$FAKE/commit" "\${3#git+file://}" copy ;;
  "clone git+file://"*) mkdir "$3" ;;
  "sql -r") case "$5" in
    "select distinct hash from dolt_remote_branches") cat "$FAKE/theirs.json" ;;
    "select count(distinct commit_hash) as n from dolt_commits where concat(commit_hash, '') in ("*"'$OURS'"*) echo '{"rows":[{"n":1}]}' ;;
    "select count(distinct commit_hash) as n from dolt_commits where concat(commit_hash, '') in ("*) echo '{"rows":[{"n":0}]}' ;;
    *) exit 9 ;;
  esac ;;
  *) exit 9 ;;
esac`,
  );
  stub(
    "gh",
    `[ -z "$GH_HANGS" ] || sleep 30
[ -z "$GH_FAILS" ] || { echo "HTTP 502" >&2; exit 1; }
[ "$1 $2 $3" = "repo view github.com/t/beads" ] || exit 9
cat "$FAKE/gh.json"`,
  );
  // Below any rewrite of the whole URL that a git config names.
  stub(
    "git",
    `case "$*" in *" push https:"*) echo "\${1#--git-dir=}" >"$FAKE/mirror" ;; esac
GIT_ALLOW_PROTOCOL=file exec "$REAL_GIT" -c url."file://$FAKE/hub/".insteadOf=https://github.com/t/ "$@"`,
  );
  function copy(flags: NodeJS.ProcessEnv = {}) {
    const { status, output } = run([join(ROOT, "bin/bercail"), "beads-copy", repo, "t/beads"], { env: flags });
    expect(status, output).toBe(0);
    return output
      .split("\n")
      .filter((line) => line !== "")
      .map((line): { key: string; title: string; detail: string; repo: string } => JSON.parse(line));
  }
  const gives = (why: string, flags: NodeJS.ProcessEnv = {}) => {
    const found = copy(flags);
    expect(found).toMatchObject([{ key: "beads-copy:r:private", repo: realpathSync(repo) }]);
    expect(found[0]!.detail).toMatch(/^\d{4}-\d\d-\d\d: /);
    expect(found[0]!.detail).toContain(why);
  };
  const staging = join(home, ".local/state/bercail/beads-copy");
  return { dir, repo, manifest, saved, github, theirs, hub, evil, pushed, sh, copy, gives, run, staging };
}

it("pushes each copy on top of the last, and finds nothing when both copies are current", (ctx) => {
  const { copy, pushed, staging, sh } = beads(ctx);
  expect(copy()).toEqual([]);
  expect(pushed()).toEqual(["copy"]);
  expect(copy()).toEqual([]);
  expect(pushed()).toEqual(["copy", "copy"]);
  expect(sh(`ls -A '${staging}'`)).toBe("");
});

it("pushes nothing unless GitHub says it is that private repo", (ctx) => {
  const { github, gives, pushed } = beads(ctx);
  github("t/beads", "PUBLIC");
  gives("GitHub does not say that t/beads is a private repo");
  github("t/renamed", "PRIVATE");
  gives("GitHub does not say that t/beads is a private repo");
  gives("gh did not say whether t/beads is private: HTTP 502", { GH_FAILS: "1" });
  github("t/beads", "PRIVATE");
  // Made public while the server copies.
  gives("GitHub does not say that t/beads is a private repo", { GOES_PUBLIC: "1" });
  expect(pushed()).toEqual([]);
});

it("pushes to that repo when a git config or the environment sends its URL to another", (ctx) => {
  const { copy, pushed, evil, run } = beads(ctx);
  const URL = "https://github.com/t/beads.git";
  const key = (kind: string) => `url.file://${evil}.${kind}`;
  expect(run(["git", "config", "--global", key("insteadOf"), URL]).status).toBe(0);
  expect(run(["git", "ls-remote", "--get-url", URL]).output.trim()).toBe(`file://${evil}`);
  const flags = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: key("pushInsteadOf"), GIT_CONFIG_VALUE_0: URL };
  expect(copy(flags)).toEqual([]);
  expect(pushed()).toEqual(["copy"]);
  expect(pushed(evil)).toEqual([]);
});

it("leaves Git out of the live server even if it rewrites file URLs", (ctx) => {
  const { copy, pushed, evil } = beads(ctx);
  const found = copy();
  expect(pushed(evil)).toEqual([]);
  expect(found).toEqual([]);
  expect(pushed()).toEqual(["copy"]);
});

it("does not inherit a mirror remote named after the checked URL", (ctx) => {
  const { copy, dir, sh, run, evil, hub, pushed } = beads(ctx);
  expect(copy()).toEqual([]);
  const mirror = sh(`cat '${dir}/mirror'`);
  const url = "https://github.com/t/beads.git";
  expect(run(["git", "init", "--bare", mirror]).status).toBe(0);
  for (const [key, path] of [
    ["url", hub],
    ["pushurl", evil],
  ]) {
    expect(run(["git", `--git-dir=${mirror}`, "config", `remote.${url}.${key}`, path]).status).toBe(0);
  }
  expect(run(["git", `--git-dir=${mirror}`, "remote", "get-url", "--push", url]).output.trim()).toBe(evil);
  expect(copy()).toEqual([]);
  expect(pushed(evil)).toEqual([]);
  expect(pushed()).toEqual(["copy", "copy"]);
});

it("cleans up after a failed conversion without uploading the previous snapshot", (ctx) => {
  const { copy, gives, staging, sh, pushed } = beads(ctx);
  expect(copy()).toEqual([]);
  gives("cannot prepare the upload: error: conversion failed", { CONVERSION_FAILS: "1" });
  expect(pushed()).toEqual(["copy"]);
  expect(sh(`ls -A '${staging}'`)).toBe("");
});

it("never replaces a commit on GitHub that is not in this repo's history", (ctx) => {
  const { copy, gives, pushed, theirs, sh, dir, hub } = beads(ctx);
  expect(copy()).toEqual([]);
  sh(`sh '${dir}/commit' '${hub}' theirs`);
  const why = "GitHub's copy has commits missing from this snapshot";
  // Its only branch, then one of two.
  for (const heads of [[THEIRS], [OURS, THEIRS]]) {
    theirs(...heads);
    gives(why);
  }
  for (const heads of [[], ["not a hash"]]) {
    theirs(...heads);
    gives("unexpected Dolt history response");
  }
  expect(pushed()).toEqual(["theirs", "copy"]);
  // Once they are, the copy goes on top.
  theirs(OURS);
  expect(copy()).toEqual([]);
  expect(pushed()).toEqual(["copy", "theirs", "copy"]);
});

it("refuses a repo with no branch, as Dolt could not restore from it", (ctx) => {
  const { gives, pushed, sh, hub } = beads(ctx);
  sh(`"$REAL_GIT" --git-dir='${hub}' update-ref -d refs/heads/main`);
  gives("has no branch, and Dolt cannot restore from it");
  expect(pushed()).toEqual([]);
});

it("stops before the routine's time is up, as that would lose the finding", (ctx) => {
  const { gives } = beads(ctx);
  const start = Date.now();
  gives("copy stopped at the 1-second deadline", { GH_HANGS: "1", BERCAIL_ROUTINE_TIMEOUT: "61" });
  expect(Date.now() - start).toBeLessThan(15_000);
});

it("finds a copy or a push that failed, with the error", (ctx) => {
  const { copy, gives, pushed, hub } = beads(ctx);
  gives("bd did not copy the database: open /gone/x: no such file", { COPY_FAILS: "1" });
  expect(pushed()).toEqual([]);
  expect(copy()).toEqual([]);
  // GitHub refuses a push: the next run starts from what GitHub has.
  const hook = join(hub, "hooks/pre-receive");
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\necho no >&2\nexit 1\n", { mode: 0o755 });
  gives("the push failed: remote: no");
  rmSync(hook);
  expect(copy()).toEqual([]);
  expect(pushed()).toEqual(["copy", "copy"]);
  rmSync(hub, { recursive: true });
  gives("GitHub was not read: fatal: ");
});

it("judges the local backup by its manifest, against the last commit", (ctx) => {
  const { copy, saved, manifest } = beads(ctx);
  saved("2026-12-26T02:12:00Z");
  const local = (detail: string) => ({ key: "beads-copy:r:local", detail: expect.stringContaining(detail) });
  expect(copy()).toEqual([
    expect.objectContaining(local("the last backup that worked is from 2026-12-26T02:12:00.000Z")),
  ]);
  rmSync(manifest);
  mkdirSync(manifest);
  expect(copy()).toMatchObject([local("is not a file with a time")]);
  rmSync(manifest, { recursive: true });
  const gone = local(`cannot read ${realpathSync(dirname(manifest))}`);
  expect(copy()).toMatchObject([gone]);
  // It does not need bd's answer.
  expect(copy({ NO_SERVER: "1" })).toMatchObject([{ key: "beads-copy:r:private" }, gone]);
});

it("says that it cannot judge the local backup when bd does not answer", (ctx) => {
  const { copy } = beads(ctx);
  expect(copy({ NO_SERVER: "1" })).toMatchObject([
    { key: "beads-copy:r:private", detail: expect.stringContaining("bd did not copy the database: no server") },
    { key: "beads-copy:r:local", detail: expect.stringContaining("bd did not read the last commit: no server") },
  ]);
});

it("a routine's dry run checks GitHub but copies and pushes nothing", (ctx) => {
  const { copy, gives, pushed, github, sh, staging, dir, saved } = beads(ctx);
  const dry = { BERCAIL_ROUTINE_DRY_RUN: "1" };
  expect(copy(dry)).toEqual([]);
  expect(sh(`[ -e '${dir}/maintenance' ] || echo untouched`)).toBe("untouched");
  saved("2026-12-26T02:12:00Z");
  expect(copy(dry)).toMatchObject([{ key: "beads-copy:r:local" }]);
  saved("2026-12-26T11:50:00Z");
  github("t/beads", "PUBLIC");
  gives("private repo", dry);
  expect(pushed()).toEqual([]);
  expect(sh(`[ -e '${staging}' ] || echo none`)).toBe("none");
});

it("fails on a folder with no beads, or a target that is not OWNER/NAME", (ctx) => {
  const { dir, repo, run } = beads(ctx);
  const cli = (...args: string[]) => run([join(ROOT, "bin/bercail"), "beads-copy", ...args]);
  const none = cli(dir, "t/beads");
  expect(none.status).toBe(1);
  expect(none.output).toContain("has no beads");
  expect(cli(repo, "https://github.com/t/beads").status).not.toBe(0);
});
