// A stray gt command initializes a repo. Write its files by hand: detection
// needs evidence of a stack, not just the config that command left behind.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

async function fixture() {
  const { dir, need, source } = shellChild();
  const { direct, bash, stdout, ok, env, localOut } = await source(
    'set -o pipefail\nsource "$ROOT/lib/git-backend.sh"',
  );
  async function repo(name: string) {
    const path = join(dir, name);
    await direct(
      `mkdir -p "$1"
       git -C "$1" init -q
       git -C "$1" config user.email test@example.com
       git -C "$1" config user.name test
       printf 'base\\n' >"$1/file.txt"
       git -C "$1" add file.txt
       git -C "$1" commit -qm base`,
      path,
    );
    return path;
  }
  const git = (path: string, ...args: string[]) => direct('git -C "$@"', path, ...args);
  // Bats used $(git_dir …) only as a path, in a redirect or an argument: its status didn't count.
  const gitDir = async (path: string) =>
    (await stdout('git -C "$1" rev-parse --path-format=absolute --git-common-dir', path)).output;
  async function graphite(path: string, trunk = "master", trunks = [trunk]) {
    const config = { trunk, trunks: trunks.map((name) => ({ name })) };
    writeFileSync(join(await gitDir(path), ".graphite_repo_config"), `${JSON.stringify(config)}\n`);
  }
  const remote = (path: string, url: string) =>
    direct('git -C "$1" remote remove origin 2>/dev/null || true\ngit -C "$1" remote add origin "$2"', path, url);
  function origin(name: string) {
    const bin = join(dir, `${name}-bin`);
    mkdirSync(bin);
    function script(body: string) {
      writeFileSync(join(bin, "origin"), `#!/bin/sh\n${body}\n`, { mode: 0o777 });
    }
    return { bin, log: join(dir, `${name}.log`), script };
  }

  // Most callers compare only stdout, not the exit status or warnings.
  const backend = async (path: string) => (await stdout('git_backend "$1"', path)).output;
  const usesGt = async (path: string) => (await backend(path)) === "gt";
  return {
    dir,
    env,
    need,
    direct,
    localOut,
    repo,
    git,
    gitDir,
    graphite,
    remote,
    origin,
    bash,
    stdout,
    ok,
    backend,
    usesGt,
  };
}

it("an auto-created Graphite config, even with a trunk ref, is not Graphite", async () => {
  const { repo, git, graphite, usesGt } = await fixture();
  const plain = await repo("plain");
  expect(await usesGt(plain)).toBe(false);
  await graphite(plain);
  expect(await usesGt(plain)).toBe(false);
  await git(plain, "update-ref", "refs/branch-metadata/master", "HEAD");
  expect(await usesGt(plain)).toBe(false);
});

it("branch metadata refs for a non-trunk branch are Graphite, from any worktree", async () => {
  const { dir, repo, git, graphite, usesGt } = await fixture();
  const path = await repo("gt-refs");
  const sibling = join(dir, "gt-refs.feat");
  await git(path, "worktree", "add", "-q", "-b", "feat", sibling);
  await graphite(path);
  await git(path, "update-ref", "refs/branch-metadata/stack/one", "HEAD");
  expect(await usesGt(path)).toBe(true);
  expect(await usesGt(sibling)).toBe(true);
});

it("metadata refs of any configured trunk do not count", async () => {
  const { repo, git, graphite, usesGt } = await fixture();
  const path = await repo("gt-trunks");
  await graphite(path, "main", ["main", "sandbox"]);
  await git(path, "update-ref", "refs/branch-metadata/sandbox", "HEAD");
  expect(await usesGt(path)).toBe(false);
});

it("the metadata store counts only rows with a parent; unreadable skips Graphite and warns", async (ctx) => {
  const { dir, env, need, direct, repo, gitDir, graphite, usesGt, bash } = await fixture();
  const path = await repo("gt-db");
  await graphite(path);
  env.HANDOFF_SQLITE3_BIN = join(dir, "no-sqlite3");
  writeFileSync(join(await gitDir(path), ".graphite_metadata.db"), "");
  async function warning() {
    const result = await bash('backend="$(git_backend "$1")"; [[ "$backend" == gt ]]', path);
    expect(result.status, result.output).not.toBe(0);
    return result.output;
  }
  expect(await warning()).toContain("under [git]");
  env.HANDOFF_SQLITE3_BIN = undefined;
  need(ctx, "sqlite3");
  expect(await warning()).toContain("under [git]");
  rmSync(join(await gitDir(path), ".graphite_metadata.db"), { force: true });
  async function row(branch: string, parent?: string) {
    await direct(
      'sqlite3 "$1" "$2"',
      join(await gitDir(path), ".graphite_metadata.db"),
      `create table if not exists branch_metadata (branch_name text primary key, parent_branch_name text);
     insert into branch_metadata values ('${branch}', ${parent ? `'${parent}'` : "null"});`,
    );
  }
  await row("master");
  await row("stray-branch");
  const err = await warning();
  expect(err).toContain("tracks no branch");
  expect(err).not.toContain("cannot read");
  await row("feat", "master");
  expect(await usesGt(path)).toBe(true);
});

it("[git] in config.toml settles the backend for one repo, from any worktree", async () => {
  const { dir, env, repo, git, graphite, stdout, backend, usesGt } = await fixture();
  const plain = await repo("ov-plain");
  const real = await repo("ov-real");
  const sibling = join(dir, "ov-real.feat");
  await git(real, "worktree", "add", "-q", "-b", "feat", sibling);
  await graphite(real);
  await git(real, "update-ref", "refs/branch-metadata/feat", "HEAD");
  const cfg = join(dir, "ov.toml");
  env.BERCAIL_CONFIG = cfg;
  writeFileSync(
    cfg,
    `[git] # by main checkout
"${real}" = "gh"   # no longer stacks here
'${plain}' = "gt"

[bstack]
"${dir}/ov-other" = "gt"
`,
  );
  expect(await usesGt(real)).toBe(false);
  expect(await usesGt(sibling)).toBe(false);
  expect(await usesGt(plain)).toBe(true);
  expect((await stdout('git_backend "$1" 2>&1 >/dev/null', plain)).output).toBe("");
  writeFileSync(
    cfg,
    `[bstack]
"${real}" = "gh"

[git]
"${dir}/ov-other" = "gh"
"${plain}" = "maybe"
`,
  );
  expect(await usesGt(real)).toBe(true);
  expect((await stdout('git_backend "$1" 2>/dev/null', plain)).output).toBe("gh");
  writeFileSync(cfg, `["git"]\n"${plain}" = "origin"\n`);
  expect(await backend(plain)).toBe("origin");
  const home = join(dir, "ov-home");
  mkdirSync(home);
  const local = await repo("ov-home/repo");
  writeFileSync(cfg, '[git]\n"~/repo" = "gt"\n');
  expect((await stdout('HOME="$1" git_backend "$2"', home, local)).output).toBe("gt");
  rmSync(cfg, { force: true });
  expect(await usesGt(real)).toBe(true);
});

it("a [graphite] entry no longer chooses the backend", async () => {
  const { dir, env, repo, backend } = await fixture();
  const plain = await repo("old-plain");
  env.BERCAIL_CONFIG = join(dir, "old.toml");
  writeFileSync(env.BERCAIL_CONFIG, `[graphite]\n"${plain}" = true\n`);
  expect(await backend(plain)).toBe("gh");
});

it("Origin host match is offline; a GitHub remote is never probed", async () => {
  const { repo, origin, remote, stdout, ok } = await fixture();
  const path = await repo("ori-off");
  const { bin, log, script } = origin("ori-off");
  script(`printf '%s\\n' "$*" >>"${log}"
printf '%s\\n' '{"mirrorStatus":"no-mirror"}'`);
  writeFileSync(log, "");
  await remote(path, "https://github.com/acme/widgets.git");
  expect((await stdout('PATH="$1:$PATH" git_backend "$2"', bin, path)).output).toBe("gh");
  expect(statSync(log, { throwIfNoEntry: false })?.size ?? 0).toBe(0);
  const matches = () => ok("git_backend_origin_remote", path);
  expect(await matches()).toBe(false);
  await remote(path, "git@origin.cursor.com:acme/widgets.git");
  expect(await matches()).toBe(true);
  await remote(path, "https://origin.cursor.com/git/acme/widgets.git");
  expect(await matches()).toBe(true);
  await remote(path, "https://origin-staging.cursor.com/acme/widgets");
  expect(await matches()).toBe(true);
  await remote(path, "https://github.com/origin.cursor.com/acme/widgets.git");
  expect(await matches()).toBe(false);
});

it("Origin ownership is mirrorStatus; unknown ownership warns and stays gh", async () => {
  const { dir, env, repo, remote, origin, localOut, stdout, ok } = await fixture();
  const path = await repo("ori-own");
  await remote(path, "https://origin.cursor.com/acme/widgets.git");
  const { bin, log, script } = origin("ori-own");
  script(`printf '%s\\n' "$*" >>"$BERCAIL_ORIGIN_LOG"
if [ "$1" = "repo" ] && [ "$2" = "view" ]; then
  printf '%s\\n' "{\\"mirrorStatus\\":\\"\${ORIGIN_STATUS}\\"}"
  exit 0
fi
exit 1`);
  env.BERCAIL_ORIGIN_LOG = log;
  const ownership = async (status: string) =>
    (await stdout('PATH="$1:$PATH" ORIGIN_STATUS="$2" git_backend "$3"', bin, status, path)).output;
  for (const status of ["no-mirror", "outbound"]) {
    writeFileSync(log, "");
    expect(await ownership(status)).toBe("origin");
    expect(await ok("grep", "-q", "repo view --json mirrorStatus", log)).toBe(true);
  }
  writeFileSync(log, "");
  expect(await ownership("inbound")).toBe("gh");
  expect(await ownership("other")).toBe("gh");
  writeFileSync(log, "");
  const missing = join(dir, "ori-missing.err");
  expect((await stdout('PATH=/usr/bin:/bin git_backend "$1" 2>"$2"', path, missing)).output).toBe("gh");
  expect(await ok("grep", "-q", "\\[git\\]", missing)).toBe(true);
  script("printf 'origin: not logged in\\n' >&2\nexit 1");
  const failed = join(dir, "ori-fail.err");
  expect((await stdout('PATH="$1:$PATH" git_backend "$2" 2>"$3"', bin, path, failed)).output).toBe("gh");
  expect(await ok("grep", "-q", "origin repo view failed", failed)).toBe(true);
  expect(await ok("grep", "-q", "\\[git\\]", failed)).toBe(true);
  script("exit 130");
  await localOut("shell");
  const interrupted = join(dir, "ori-int.err");
  // The caller must get 130 and no backend, not be interrupted itself.
  const result = await stdout('PATH="$1:$PATH" git_backend "$2" 2>"$3"', bin, path, interrupted);
  expect(result).toEqual({ status: 130, output: "" });
  expect(await ok("grep", "-q", "using gh", interrupted)).toBe(false);
});

it("exported SHELLOPTS lets a Bash worker inherit pipefail without letting its child hold the pipe open", async () => {
  const { stdout } = await fixture();
  const result = await stdout(`
    export SHELLOPTS
    before=$(declare -p SHELLOPTS)
    _git_backend_bounded 2 bash -c '
      shopt -qo pipefail || exit 42
      (sleep 4; echo leaked) &
      echo done
    ' || exit $?
    [[ $(declare -p SHELLOPTS) == "$before" ]]`);
  expect(result).toEqual({ status: 0, output: "done" });
});

it("the shared bounder cleans up children on success and preserves command streams and exit status", async (ctx) => {
  const { dir, need, localOut, stdout } = await fixture();
  need(ctx, "timeout");
  await localOut("child");
  const pidFile = join(dir, "child");
  // The bounder gives this sleep a group of its own, outside start's group.
  let pending = false;
  function stopChild() {
    if (!pending || !existsSync(pidFile)) return;
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
    pending = false;
  }
  onTestFinished(stopChild);
  for (const code of [0, 42]) {
    pending = true;
    const result = await stdout(
      `exec timeout 8 bash -c "$1" _ "$ROOT/lib/git-backend.sh" "$2" "$3"`,
      `source "$1"
      rc=0
      capture="$(_git_backend_bounded 2 bash -c '
        sleep 60 &
        printf "%s\\n" "$!" >"$1/child"
        printf "out\\n"
        printf "err\\n" >&2
        exit "$2"
      ' _ "$2" "$3" 2>"$2/err")" || rc=$?
      printf "%s\\n" "$capture"
      exit "$rc"`,
      dir,
      String(code),
    );
    const child = readFileSync(pidFile, "utf8").trimEnd();
    const state = await stdout('ps -o stat= -p "$1" 2>/dev/null || true', child);
    stopChild();
    expect(result).toEqual({ status: code, output: "out" });
    expect(readFileSync(join(dir, "err"), "utf8").replaceAll("\0", "").replace(/\n+$/, "")).toBe("err");
    expect(state.output === "" || state.output.startsWith("Z"), `${child}: ${state.output}`).toBe(true);
  }
});

it("graphite config path is resolved against the repo root", async () => {
  const { dir, repo, git, direct, stdout, usesGt } = await fixture();
  const path = await repo("gt-rel");
  const printed = await direct(
    'printed="$(git -C "$1" rev-parse --git-path .graphite_repo_config)"\n_sc_out=$printed',
    path,
  );
  const cfg = printed.startsWith("/") ? printed : `${path}/${printed}`;
  mkdirSync(dirname(cfg), { recursive: true });
  writeFileSync(cfg, '{"trunk":"master"}\n');
  await git(path, "update-ref", "refs/branch-metadata/feat", "HEAD");
  expect((await stdout('git_backend_graphite_config "$1"', path)).output).toBe(cfg);
  await direct('cd "$1"', dir);
  expect(await usesGt(path)).toBe(true);
  expect(await stdout('git_backend_graphite_config "$1"', path)).toEqual({ status: 0, output: cfg });
});

it("an origin hosted on Entire (et/) is entire, offline; a GitHub mirror on Entire stays gh", async () => {
  const { dir, env, repo, remote, backend } = await fixture();
  const path = await repo("ent");
  await remote(path, "entire://aws-us-east-2.entire.io/et/acme/widgets");
  expect(await backend(path)).toBe("entire");
  await remote(path, "entire://aws-us-east-2.entire.io/gh/acme/widgets");
  expect(await backend(path)).toBe("gh");
  await remote(path, "https://github.com/acme/et/widgets.git");
  expect(await backend(path)).toBe("gh");
  env.BERCAIL_CONFIG = join(dir, "ent.toml");
  writeFileSync(env.BERCAIL_CONFIG, `[git]\n"${path}" = "entire"\n`);
  expect(await backend(path)).toBe("entire");
});

it("Entire capture: settings.local.json's enabled, else a settings.json that does not say false", async () => {
  const { direct, ok, repo, git } = await fixture();
  const root = await repo("cap");
  mkdirSync(join(root, ".entire"), { recursive: true });
  const project = join(root, ".entire/settings.json");
  const local = join(root, ".entire/settings.local.json");
  const capture = () => ok("git_backend_entire_capture", root);
  expect(await capture()).toBe(false);
  writeFileSync(project, '{"telemetry": false}\n');
  expect(await capture()).toBe(true);
  writeFileSync(project, '{"enabled": false}\n');
  expect(await capture()).toBe(false);
  writeFileSync(local, '{"enabled": true}\n');
  expect(await capture()).toBe(true);
  writeFileSync(project, '{"enabled": true}\n');
  writeFileSync(local, '{"enabled": false}\n');
  expect(await capture()).toBe(false);
  writeFileSync(local, '{"log_level": "debug"}\n');
  expect(await capture()).toBe(true);
  // As entire enable --local leaves it: no settings.json.
  rmSync(project);
  expect(await capture()).toBe(false);
  writeFileSync(local, '{"enabled": true}\n');
  expect(await capture()).toBe(true);
  writeFileSync(local, '{"enabled": false}\n');
  expect(await capture()).toBe(false);
  writeFileSync(project, '{"enabled": true}\n');
  await git(root, "add", "-f", ".entire/settings.local.json");
  expect(await capture()).toBe(true);
  writeFileSync(project, '{"enabled": false}\n');
  writeFileSync(local, '{"enabled": true}\n');
  expect(await capture()).toBe(false);
  rmSync(project);
  expect(await capture()).toBe(false);
  writeFileSync(join(root, ".git/index"), "broken");
  writeFileSync(local, '{"enabled": false}\n');
  expect(await capture()).toBe(true);
  // A pipe is never read. The writer lets a read that happens end.
  rmSync(local);
  await direct('mkfifo "$1"', project);
  const writer = spawn("sh", ["-c", "printf '{}' >\"$1\"", "sh", project]);
  onTestFinished(() => void writer.kill());
  expect(await capture()).toBe(false);
});
