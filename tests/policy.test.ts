// Repo policy, local overrides, trust and the guard decisions they produce.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, type TestContext, vi } from "vite-plus/test";
import { shellChild } from "./shell_child.ts";

vi.setConfig({ testTimeout: 300_000 });

async function fixture(ctx: TestContext) {
  const { dir, env, source, need } = shellChild();
  env.BATS_TEST_TMPDIR = dir;
  env.BATS_TEST_NUMBER = String(ctx.task.file.tasks.indexOf(ctx.task) + 1);
  env.GIT_ALLOW_PROTOCOL = "file";
  const guards = env.PATH!.split(":")[0]!;
  for (const tool of ["mise", "gh", "curl", "wget"]) {
    writeFileSync(join(guards, tool), `#!/bin/sh\necho "${tool} $*" >>"$BATS_TEST_TMPDIR/blocked"\nexit 127\n`, {
      mode: 0o777,
    });
  }
  // The guard and the compiled config command both need the runner's Node, not a shim.
  const node = `'${process.execPath.replaceAll("'", "'\\''")}'`;
  writeFileSync(join(guards, "node"), `#!/bin/sh\nexec ${node} "$@"\n`, { mode: 0o777 });
  const { direct, predicate, localOut, run } = await source(String.raw`{
    NODE=${node}
    set -o pipefail
    export GIT_CONFIG_GLOBAL="$BATS_TEST_TMPDIR/gitconfig"
    export GIT_CONFIG_NOSYSTEM=1
    mkdir -p "$XDG_CONFIG_HOME/bercail"
    git config --global user.name test
    git config --global user.email test@example.com
    git config --global init.defaultBranch main
    CONFIG="$XDG_CONFIG_HOME/bercail/config.toml"
    TRUST="$XDG_STATE_HOME/bercail/policy-trust.json"
    unset BERCAIL_CONFIG ENTIRE_CONFIG_DIR

    policy() { "$ROOT/bin/bercail" policy "$@"; }
    field() { policy show --json "$1" | jq -r "$2"; }

    # Sets REPO and WT: a repo with a remote, one commit, a linked worktree.
    init_repo() {
      REPO="$BATS_TEST_TMPDIR/repo"
      git init -q "$REPO"
      git -C "$REPO" remote add origin https://example.com/repo.git
      git -C "$REPO" commit -q --allow-empty -m init
      git -C "$REPO" worktree add -q -b feature "$BATS_TEST_TMPDIR/repo.feature"
      WT="$BATS_TEST_TMPDIR/repo.feature"
      REPO="$(cd "$REPO" && pwd -P)"
      WT="$(cd "$WT" && pwd -P)"
    }

    write_policy() {
      mkdir -p "$1/.bercail"
      cat >"$1/.bercail/policy.toml" <<'EOF'
# team policy
push = 'main'   # no prompt
integrate = "direct"
pr_draft = true
release = "Bump \"VERSION\", then tag v*."
agent_may_release = false
rules = """
Use gh, never gt.
Simon merges."""
EOF
    }

    # The committed policy, merged into the worktree. Untrusted until a test trusts it.
    commit_policy() {
      init_repo
      write_policy "$REPO"
      git -C "$REPO" add .bercail/policy.toml
      git -C "$REPO" commit -q -m policy
      git -C "$WT" merge -q main
    }

    # Sets SCRATCH: a repo under $TMPDIR with no remote, which used to be a special case.
    scratch_repo() {
      SCRATCH="$TMPDIR/scratch-$BATS_TEST_NUMBER"
      git init -q "$SCRATCH"
      SCRATCH="$(cd "$SCRATCH" && pwd -P)"
    }

    # A policy file in the main checkout with the review keys in $1, untracked.
    review_policy() {
      mkdir -p "$REPO/.bercail"
      printf '%b' "$1" >"$REPO/.bercail/policy.toml"
    }
  }`);
  // Failure messages that run another command must only expand on failure.
  async function check(body: string, detail?: string) {
    const passed = await predicate(body);
    const message = !passed && detail ? await direct(`printf -v _sc_out %s "${detail}"`) : body;
    expect(passed, message).toBe(true);
  }
  return { direct, check, predicate, localOut, need, run, guards };
}

it("policy show and bare policy read a linked policy without jq", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  writeFileSync(join(guards, "jq"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  const repo = await direct(String.raw`declare REPO WT; init_repo
    mkdir "$REPO/.bercail"
    ln -s "$BATS_TEST_TMPDIR/team" "$REPO/.bercail/policy.toml"
    printf '[desk_secrets."%s"]\nop_service_account=""\n' "$REPO" >"$CONFIG"
    cd "$REPO"
    _sc_out=$REPO`);
  const missing = await run("policy");
  expect(missing.status).toBe(0);
  expect(missing.output).toContain(`file:  none (${repo}/.bercail/policy.toml)`);
  await direct(String.raw`printf 'push = "main"\nintegrate = "pr"\npr_draft = true\n' >"$BATS_TEST_TMPDIR/team"`);
  const shown = await run('policy show ignored --json "$REPO" --json');
  expect(shown.status).toBe(0);
  expect(JSON.parse(shown.output)).toMatchObject({
    file: `${repo}/.bercail/policy.toml`,
    trusted: false,
    untrusted: ["push"],
    desk_secret: null,
    brief: "push ask, integrate pr (draft PRs), releases are the person's",
    prompt: expect.stringContaining("through a pull request, opened as a draft"),
  });
  expect(await run("policy show --version")).toEqual({
    status: 2,
    output: "bercail policy: unknown option: --version",
  });
});

it.skipIf(process.platform !== "linux")("policy show refuses a checkout name Node cannot decode", async (ctx) => {
  const { direct, run } = await fixture(ctx);
  await direct(String.raw`repo="$BATS_TEST_TMPDIR/byte-"$'\nafter-lf-\xff'
    git init -q "$repo"
    git -C "$repo" commit -q --allow-empty -m init
    git -C "$repo" worktree add -q -b feature "$BATS_TEST_TMPDIR/linked"
    write_policy "$repo"
    cd "$repo"`);
  for (const command of ["policy", 'policy show --json "$repo"', 'policy show --json "$BATS_TEST_TMPDIR/linked"']) {
    const shown = await run(command);
    expect(shown.status).toBe(1);
    expect(shown.output).toContain("UTF-8");
  }
});

it("policy show fails rather than guess the trust key when Git cannot list worktrees", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  const git = await direct('declare REPO WT; init_repo; write_policy "$REPO"; _sc_out=$(command -v git)');
  writeFileSync(join(guards, "git"), `#!/bin/sh\n[ "$3" = worktree ] && exit 1\nexec '${git}' "$@"\n`, {
    mode: 0o755,
  });
  const shown = await run('policy show --json "$REPO"');
  expect(shown.status).toBe(1);
  expect(shown.output).toContain("main checkout");
});

it("policy show rejects a malformed trust file even if its last record matches", async (ctx) => {
  const { direct, run } = await fixture(ctx);
  await direct(String.raw`declare REPO WT; init_repo; write_policy "$REPO"
    mkdir -p "$(dirname "$TRUST")"
    hash=$(sha256sum <"$REPO/.bercail/policy.toml" | cut -d' ' -f1)
    jq -n --arg m "$REPO" --arg h "$hash" '{}, {($m):{sha256:$h}}' >"$TRUST"`);
  const shown = await run('policy show --json "$REPO"');
  expect(shown.status).toBe(0);
  expect(JSON.parse(shown.output)).toMatchObject({ trusted: false, policy: { push: "ask" } });
});

it.skipIf(process.getuid?.() === 0)(
  "policy show never trusts an unreadable file against an empty hash",
  async (ctx) => {
    const { direct, run } = await fixture(ctx);
    const file = await direct(String.raw`declare REPO WT; init_repo; write_policy "$REPO"
    mkdir -p "$(dirname "$TRUST")"
    jq -n --arg m "$REPO" '{($m):{sha256:""}}' >"$TRUST"
    _sc_out="$REPO/.bercail/policy.toml"
    printf '[policy."%s"]\npush="main"\n' "$REPO" >"$CONFIG"
    chmod 000 "$_sc_out" "$CONFIG"`);
    const shown = await run('policy show --json "$REPO" 2>"$BATS_TEST_TMPDIR/errors"');
    expect(shown.status).toBe(0);
    expect(JSON.parse(shown.output)).toMatchObject({ file, sha256: "", trusted: false, policy: { push: "ask" } });
    const errors = await run('cat "$BATS_TEST_TMPDIR/errors"');
    expect(errors.output).toContain(`${file}: Permission denied`);
    expect(errors.output).toContain("config.toml: Permission denied");
  },
);

it("no policy file is the default", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await check(
    `[[ "$(field "$REPO" '.policy | [.push, .agent_may_release, has("commit")] | join(" ")')" == "ask false false" ]]`,
    'no policy is not the default: $(policy show --json "$REPO")',
  );
  await check(`[[ "$(field "$REPO" '[.sources[]] | unique | join(",")')" == default ]]`);
  await check(`[[ "$(field "$REPO" '.file')" == "" ]]`);
});

it("merge_reversible: unset and false are false, true counts only once trusted or set locally", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await check(`[[ "$(field "$REPO" '.policy.merge_reversible')" == false ]]`);
  await direct(String.raw`mkdir -p "$REPO/.bercail"
    printf 'merge_reversible = false\n' >"$REPO/.bercail/policy.toml"`);
  await check(
    `[[ "$(field "$REPO" '[.policy.merge_reversible, .sources.merge_reversible] | join(" ")')" == "false repo" ]]`,
  );
  await direct(String.raw`printf 'merge_reversible = true\n' >"$REPO/.bercail/policy.toml"`);
  await check(`[[ "$(field "$REPO" '.policy.merge_reversible')" == false ]]`);
  await check(`[[ "$(field "$REPO" '.untrusted | join(",")')" == merge_reversible ]]`);
  await direct('policy trust "$REPO" >/dev/null');
  await check(`[[ "$(field "$REPO" '.policy.merge_reversible')" == true ]]`);
  await direct(String.raw`policy untrust "$REPO" >/dev/null
    printf '[policy."%s"]\nmerge_reversible = true\n' "$REPO" >"$CONFIG"`);
  await check(
    `[[ "$(field "$REPO" '[.policy.merge_reversible, .sources.merge_reversible] | join(" ")')" == "true local" ]]`,
  );
  await direct(String.raw`printf 'merge_reversible = "yes"\n' >"$REPO/.bercail/policy.toml"
    rm "$CONFIG"`);
  await check(`[[ "$(policy show --json "$REPO" 2>&1 >/dev/null)" == *'merge_reversible = "yes" is not allowed'* ]]`);
});

it("rebase_keeps_pick: unset is false, true counts only once trusted or set locally", async (ctx) => {
  const { direct, check, need } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await check(`[[ "$(field "$REPO" '.policy.rebase_keeps_pick')" == false ]]`);
  await direct(String.raw`mkdir -p "$REPO/.bercail"
    printf 'rebase_keeps_pick = true\n' >"$REPO/.bercail/policy.toml"`);
  await check(`[[ "$(field "$REPO" '.policy.rebase_keeps_pick')" == false ]]`);
  await check(`[[ "$(field "$REPO" '.untrusted | join(",")')" == rebase_keeps_pick ]]`);
  await direct('policy trust "$REPO" >/dev/null');
  await check(`[[ "$(field "$REPO" '.policy.rebase_keeps_pick')" == true ]]`);
  await direct('policy untrust "$REPO" >/dev/null');
  need(ctx, "script");
  await direct(`on_tty() {
    local rc=0 out
    out="$(SHELL=/bin/bash script -qec "$(printf '%q ' "$@")" /dev/null </dev/null)" || rc=$?
    printf '%s\\n' "\${out//$'\\r'/}"
    return "$rc"
  }`);
  await check(String.raw`on_tty "$ROOT/bin/bercail" config set "policy.\"$REPO\"" rebase_keeps_pick true >/dev/null`);
  await check(
    `[[ "$(field "$REPO" '[.policy.rebase_keeps_pick, .sources.rebase_keeps_pick] | join(" ")')" == "true local" ]]`,
  );
  await direct(String.raw`rm "$CONFIG"
    printf 'rebase_keeps_pick = "yes"\n' >"$REPO/.bercail/policy.toml"`);
  await check(`[[ "$(policy show --json "$REPO" 2>&1 >/dev/null)" == *'rebase_keeps_pick = "yes" is not allowed'* ]]`);
});

it("shep_may_run: what Shep runs with no card counts only once trusted or set locally, and only those it knows", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await check(`[[ "$(field "$REPO" '.policy.shep_may_run | length')" == 0 ]]`);
  await direct(String.raw`mkdir -p "$REPO/.bercail"
    printf 'shep_may_run = ["cleanup", "land ref delete", "trail link", "trail merge"]\n' >"$REPO/.bercail/policy.toml"`);
  await check(`[[ "$(field "$REPO" '.policy.shep_may_run | length')" == 0 ]]`);
  await check(`[[ "$(field "$REPO" '.untrusted | join(",")')" == shep_may_run ]]`);
  await direct('policy trust "$REPO" >/dev/null');
  await check(
    `[[ "$(field "$REPO" '.policy.shep_may_run | join(",")')" == "cleanup,land ref delete,trail link,trail merge" ]]`,
  );
  await check(
    `[[ "$(field "$REPO" '.prompt')" == *"Shep runs these here with no guard card (a trail link or merge only while the repo reads private), and the guard warns: cleanup, land ref delete, trail link, trail merge."* ]]`,
    `prompt: $(field "$REPO" '.prompt')`,
  );
  await direct(String.raw`policy untrust "$REPO" >/dev/null
    printf '[policy."%s"]\nshep_may_run = ["trail link"]\n' "$REPO" >"$CONFIG"`);
  await check(
    `[[ "$(field "$REPO" '[(.policy.shep_may_run | join(",")), .sources.shep_may_run] | join(" ")')" == "trail link local" ]]`,
  );
  await direct('rm "$CONFIG"');
  for (const bad of ['["deploy"]', '["cleanup", "cleanup"]', '"cleanup"']) {
    await direct("bad=$1", bad);
    await direct(String.raw`printf 'shep_may_run = %s\n' "$bad" >"$REPO/.bercail/policy.toml"`);
    await check(
      '[[ "$(policy show --json "$REPO" 2>&1 >/dev/null)" == *"shep_may_run = "*" is not allowed"* ]]',
      "$bad passed",
    );
  }
});

it("production_scripts: the scripts the guard asks before count untrusted, since they loosen nothing", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await check(`[[ "$(field "$REPO" '.policy.production_scripts | length')" == 0 ]]`);
  await direct(String.raw`mkdir -p "$REPO/.bercail"
    printf 'production_scripts = ["apps/api/scripts/add-technician.ts", "bin/deploy"]\n' >"$REPO/.bercail/policy.toml"`);
  await check(
    `[[ "$(field "$REPO" '[(.policy.production_scripts | join(",")), .sources.production_scripts, .trusted] | join(" ")')" == "apps/api/scripts/add-technician.ts,bin/deploy repo false" ]]`,
  );
  await check(
    `[[ "$(field "$REPO" '.prompt')" == *"Production: the guard asks the person before any agent runs these scripts: apps/api/scripts/add-technician.ts, bin/deploy."* ]]`,
    `prompt: $(field "$REPO" '.prompt')`,
  );
  for (const bad of ['["/srv/deploy.sh"]', '["../other/deploy.sh"]', '[""]', '"bin/deploy"']) {
    await direct("bad=$1", bad);
    await direct(String.raw`printf 'production_scripts = %s\n' "$bad" >"$REPO/.bercail/policy.toml"`);
    await check(
      '[[ "$(policy show --json "$REPO" 2>&1 >/dev/null)" == *"production_scripts = "*" is not allowed"* ]]',
      "$bad passed",
    );
  }
});

it("an untrusted policy cannot loosen the guard", async (ctx) => {
  const { direct, check, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare REPO WT; commit_policy");
  await direct('out="$(policy show --json "$REPO")"');
  await check(
    `jq -e '.policy.push == "ask" and .policy.integrate == "direct" and .policy.pr_draft == true' <<<"$out" >/dev/null`,
    "untrusted loosening applied: $out",
  );
  await check(
    `jq -e '.untrusted == ["push"] and (.sources.push | test("repo says main, not trusted"))' <<<"$out" >/dev/null`,
    "untrusted values are not named: $out",
  );
  await check(
    String.raw`jq -e '.policy.release == "Bump \"VERSION\", then tag v*." and .policy.rules == "Use gh, never gt.\nSimon merges."' <<<"$out" >/dev/null`,
    "strings did not parse: $out",
  );
  await check(
    `jq -e '.prompt | test("Use gh, never gt.") and test("guard asks the person first") and test("is not trusted")
    and test("Commit: a commit is local, so the guard lets it run with a warning")' <<<"$out" >/dev/null`,
    'the prompt text: $(jq -r .prompt <<<"$out")',
  );
  await check('policy show "$REPO" | grep "not trusted: bercail policy trust" >/dev/null');
});

it("a trusted policy applies in the main checkout and its worktrees", async (ctx) => {
  const { direct, check, localOut, predicate } = await fixture(ctx);
  await localOut("child");
  await direct("declare REPO WT; commit_policy");
  await direct('out="$(policy trust "$REPO")"');
  await check(
    '[[ "$out" == *"trusted $REPO/.bercail/policy.toml"* && "$out" == *"agents now: push main"* ]]',
    "trust did not say what it trusted: $out",
  );
  expect(await predicate('field "$REPO" .prompt | grep "is not trusted" >/dev/null')).toBe(false);
  await check(`jq -e --arg m "$REPO" '.[$m].sha256 | length == 64' "$TRUST" >/dev/null`, 'no hash in $(cat "$TRUST")');
  await check(`[[ "$(field "$REPO" '[.trusted, .policy.push] | join(" ")')" == "true main" ]]`);
  await check(
    `[[ "$(field "$WT" '[.repo, .trusted, .policy.push] | join(" ")')" == "$REPO true main" ]]`,
    'the worktree does not share the trust: $(policy show --json "$WT")',
  );
});

async function olderDesk(ctx: TestContext) {
  const { direct } = await fixture(ctx);
  const file = await direct(String.raw`declare REPO WT; commit_policy
    policy trust "$REPO"
    git -C "$WT" commit -q --allow-empty -m work
    advance_main() {
      printf 'push = "%s"\nproduction_scripts = ["bin/deploy"]\n' "$1" >"$REPO/.bercail/policy.toml"
      git -C "$REPO" commit -qm update -- .bercail/policy.toml
      policy trust "$REPO"
    }
    _sc_out="$REPO/.bercail/policy.toml"`);
  const show = async () => JSON.parse(await direct('_sc_out=$(policy show --json "$WT")'));
  return { direct, show, file };
}

it("an older desk keeps push main and follows the current trusted file when main tightens it", async (ctx) => {
  const { direct, show, file } = await olderDesk(ctx);
  const root = await direct("_sc_out=$WT");
  expect(await show()).toMatchObject({ trusted: true, policy: { push: "main", production_scripts: [] } });
  for (const push of ["main", "branch"]) {
    await direct('advance_main "$1"', push);
    expect.soft(await show()).toMatchObject({
      root,
      file,
      sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
      trusted: true,
      policy: { push, production_scripts: ["bin/deploy"] },
    });
  }
});

it("an older desk loses trust for a policy edit, even one only in the index, until restored", async (ctx) => {
  const { direct, show } = await olderDesk(ctx);
  await direct("advance_main main");
  expect.soft(await show()).toMatchObject({ trusted: true, policy: { push: "main" } });
  await direct(`echo '# desk edit' >>"$WT/.bercail/policy.toml"`);
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask" } });
  await direct(`git -C "$WT" add .bercail/policy.toml
    git -C "$WT" restore --source=HEAD --worktree .bercail/policy.toml`);
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask" } });
  await direct('git -C "$WT" restore --staged .bercail/policy.toml');
  expect(await show()).toMatchObject({ trusted: true, policy: { push: "main", production_scripts: ["bin/deploy"] } });
  await direct(`echo '# committed edit' >>"$WT/.bercail/policy.toml"
    git -C "$WT" commit -qam edit`);
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask" } });
  await direct('git -C "$WT" restore --source=HEAD~ --staged --worktree .bercail/policy.toml');
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask" } });
});

it("an older desk takes nothing from a main policy that is trusted but uncommitted, or committed but untrusted", async (ctx) => {
  const { direct, show } = await olderDesk(ctx);
  await direct("advance_main main");
  await direct(`echo 'agent_may_release = true' >>"$REPO/.bercail/policy.toml"
    policy trust "$REPO"`);
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask", agent_may_release: false } });
  await direct('git -C "$REPO" commit -qam loosen');
  expect.soft(await show()).toMatchObject({ trusted: true, policy: { push: "main", agent_may_release: true } });
  await direct(`echo 'merge_reversible = true' >>"$REPO/.bercail/policy.toml"
    git -C "$REPO" commit -qam loosen`);
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask", agent_may_release: false } });
});

it("untrust from an older desk revokes its inherited push main", async (ctx) => {
  const { direct, show } = await olderDesk(ctx);
  await direct("advance_main main");
  expect.soft(await show()).toMatchObject({ trusted: true, policy: { push: "main" } });
  await direct('policy untrust "$WT"');
  expect(await show()).toMatchObject({ trusted: false, policy: { push: "ask" } });
});

it("an edited file or untrust goes back to asking", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; commit_policy");
  await direct(String.raw`policy trust "$REPO" >/dev/null
    printf 'pr_draft = false\n' >>"$WT/.bercail/policy.toml"`);
  await check(
    `[[ "$(field "$WT" '[.trusted, .policy.push] | join(" ")')" == "false ask" ]]`,
    'an edited policy kept its trust: $(policy show --json "$WT")',
  );
  await check(`[[ "$(field "$REPO" '.trusted')" == true ]]`);
  await direct('git -C "$WT" checkout -q -- .bercail/policy.toml');
  await check('policy untrust "$REPO" | grep "untrusted $REPO" >/dev/null');
  await check(`[[ "$(field "$REPO" '[.trusted, .policy.push] | join(" ")')" == "false ask" ]]`);
});

it("untrust from a worktree replaces only the main entry without jq, then leaves the file alone", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  const main = await direct(String.raw`declare REPO WT; init_repo
    mkdir -p "$(dirname "$TRUST")"
    jq -n --arg m "$REPO" --arg w "$WT" '{($m):null,($w):{sha256:"other"},receipt:"keep"}' >"$TRUST"
    ln "$TRUST" "$TRUST.before"
    cd "$WT"
    _sc_out=$REPO`);
  const trust = await direct("_sc_out=$TRUST");
  writeFileSync(join(guards, "jq"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  expect(await run('policy untrust "$WT" --version')).toEqual({
    status: 0,
    output: `untrusted ${main}: the guard asks again`,
  });
  const replaced = statSync(trust);
  expect(replaced.ino).not.toBe(statSync(`${trust}.before`).ino);
  expect(replaced.mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(trust, "utf8"))).toEqual({
    [`${main}.feature`]: { sha256: "other" },
    receipt: "keep",
  });
  expect(await run("policy untrust")).toEqual({ status: 0, output: `${main} was not trusted` });
  expect(statSync(trust).ino).toBe(replaced.ino);
});

it("untrust strips trailing newlines from the physical first-line key like the Bash writer", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  const key = await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    git init -q $'prefix\nmain'
    git -C $'prefix\nmain' commit -q --allow-empty -m init
    git -C $'prefix\nmain' worktree add -q -b feature "$PWD/linked"
    key="$(pwd -P)/real"
    mkdir "$key"$'\n\n'
    ln -s "$key"$'\n\n' prefix
    mkdir -p "$(dirname "$TRUST")"
    jq -n --arg key "$key" '{($key):{},($key+"\n\n"):"keep"}' >"$TRUST"
    _sc_out=$key`);
  const trust = await direct("_sc_out=$TRUST");
  writeFileSync(join(guards, "jq"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  expect(await run("policy untrust linked")).toEqual({ status: 0, output: `untrusted ${key}: the guard asks again` });
  expect(JSON.parse(readFileSync(trust, "utf8"))).toEqual({ [`${key}\n\n`]: "keep" });
});

it("untrust refuses multiple trust objects without claiming the checkout was not trusted", async (ctx) => {
  const { direct, run } = await fixture(ctx);
  const trust = await direct(String.raw`declare REPO WT; init_repo
    mkdir -p "$(dirname "$TRUST")"
    jq -n --arg m "$REPO" '{}, {($m):{sha256:"old"}}' >"$TRUST"
    _sc_out=$TRUST`);
  const before = readFileSync(trust);
  const result = await run('policy untrust "$REPO"');
  expect(result.status).toBe(1);
  expect(result.output).toContain(trust);
  expect(readFileSync(trust)).toEqual(before);
});

it.skipIf(process.platform !== "linux")(
  "trust and untrust never write a state path Node decoded with replacement",
  async (ctx) => {
    const { direct, run } = await fixture(ctx);
    const trust = await direct(String.raw`declare REPO WT; commit_policy
    export XDG_STATE_HOME="$BATS_TEST_TMPDIR/state-"$'\xff'
    other="$BATS_TEST_TMPDIR/state-"$'\xef\xbf\xbd'"/bercail"
    mkdir -p "$other"
    jq -n --arg m "$REPO" '{($m):{}}' >"$other/policy-trust.json"
    _sc_out="$other/policy-trust.json"`);
    const before = readFileSync(trust);
    for (const verb of ["trust", "untrust"]) {
      const result = await run(`policy ${verb} "$REPO"`);
      expect(result.status).toBe(1);
      expect(result.output).toContain("UTF-8");
      expect(readFileSync(trust)).toEqual(before);
    }
  },
);

it("preview shows the sha256, the repo, the file and the diff against the version last trusted, and writes nothing", async (ctx) => {
  const { direct, check, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare REPO WT old hash; commit_policy");
  await direct(`hash="$(field "$REPO" .sha256)"
    out="$(policy preview "$REPO")"`);
  await check(
    String.raw`[[ "$out" == "sha256: $hash"$'\n'"repo:   $REPO"$'\n'"file:   $REPO/.bercail/policy.toml"$'\n'* ]]`,
    "head: $out",
  );
  await check(
    `[[ "$out" == *"No version of it was trusted before; the whole file:"*"+push = 'main'   # no prompt"* ]]`,
    "first: $out",
  );
  await check('[[ ! -e "$TRUST" ]]', 'a preview wrote $(cat "$TRUST")');
  await direct(String.raw`policy trust "$REPO" >/dev/null
    old="$(git -C "$REPO" rev-parse HEAD)"
    printf 'merge_reversible = true\n' >>"$REPO/.bercail/policy.toml"
    git -C "$REPO" commit -qam loosen
    out="$(policy preview "$REPO")"`);
  await check(
    '[[ "$out" == *"against the version last trusted (sha256 $hash, "*", in commit ${old:0:12}):"* ]]',
    "last: $out",
  );
  await check(String.raw`[[ "$out" == *$'\n+merge_reversible = true'* && "$out" != *"+push"* ]]`, "diff: $out");
  await check('[[ "$(field "$REPO" .trusted)" == false ]]');
  // A version trusted but never committed: the whole file, saying so.
  await direct(String.raw`printf 'pr_draft = false\n' >>"$REPO/.bercail/policy.toml"
    policy trust "$REPO" >/dev/null
    git -C "$REPO" checkout -q -- .bercail/policy.toml
    out="$(policy preview "$REPO")"`);
  await check(`[[ "$out" == *"is in no commit on HEAD; the whole file:"*"+push = 'main'"* ]]`, "uncommitted: $out");
  await direct('policy trust "$REPO" >/dev/null');
  await check('[[ "$(policy preview "$REPO")" == *"It is trusted already, as this sha256"* ]]');
});

it("preview pins and diffs one worktree snapshot against the trusted bytes without jq", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  const [git, repo, wt, card] = (
    await direct(String.raw`declare REPO WT; commit_policy
    cd "$WT"
    printf 'old\000\377\n' >.bercail/policy.toml
    git commit -qam binary
    policy trust "$WT" >/dev/null
    printf 'new\000\376\n' >.bercail/policy.toml
    printf -v _sc_out '%s\n%s\n%s\n%s' "$(command -v git)" "$REPO" "$WT" "$BATS_TEST_TMPDIR/card"`)
  ).split("\n");
  writeFileSync(join(guards, "jq"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  writeFileSync(
    join(guards, "git"),
    `#!/bin/sh\nif [ "$3" = rev-list ]; then echo changed >.bercail/policy.toml; fi\nexec '${git}' "$@"\n`,
    { mode: 0o755 },
  );
  const result = await run('policy preview "$WT" --version >"$BATS_TEST_TMPDIR/card"');
  expect(result).toEqual({ status: 0, output: "" });
  const text = readFileSync(card!, "latin1");
  const hash = createHash("sha256").update("new\0\xfe\n", "latin1").digest("hex");
  expect(text.split("\n").slice(0, 3)).toEqual([
    `sha256: ${hash}`,
    `repo:   ${repo}`,
    `file:   ${wt}/.bercail/policy.toml`,
  ]);
  expect(text).toContain("\n-old\0\xff\n+new\0\xfe\n");
  expect(readFileSync(`${wt}/.bercail/policy.toml`, "utf8")).toBe("changed\n");
});

it("preview finds the trusted empty blob rather than the commit that deleted it", async (ctx) => {
  const { direct, run } = await fixture(ctx);
  const empty = await direct(String.raw`declare REPO WT; init_repo
    cd "$REPO"
    review_policy ''
    git add .bercail/policy.toml
    git commit -qm empty
    policy trust >/dev/null
    _sc_out=$(git rev-parse HEAD)
    git rm -q .bercail/policy.toml
    git commit -qm deleted
    review_policy 'push = "branch"\n'`);
  const preview = await run("policy preview");
  expect(preview.status, preview.output).toBe(0);
  expect(preview.output).toContain(`in commit ${empty.slice(0, 12)}):`);
  expect(preview.output).toContain('\n+push = "branch"');
});

it("preview shows no text from a linked policy file or folder", async (ctx) => {
  const { direct, check, predicate } = await fixture(ctx);
  await direct("declare REPO WT err; commit_policy");
  await direct(String.raw`printf 'secret = "kept-outside"\n' >"$BATS_TEST_TMPDIR/outside.toml"
    ln -sf "$BATS_TEST_TMPDIR/outside.toml" "$WT/.bercail/policy.toml"`);
  expect(await predicate('err="$(policy preview "$WT" 2>&1)"')).toBe(false);
  await check(
    '[[ "$err" == *"is a link, so its text may be outside the checkout"* && "$err" != *kept-outside* ]]',
    "error: $err",
  );
  await direct(`rm -r "$WT/.bercail" && ln -s "$BATS_TEST_TMPDIR" "$WT/.bercail"
    cp "$REPO/.bercail/policy.toml" "$BATS_TEST_TMPDIR/policy.toml"`);
  expect(await predicate('err="$(policy preview "$WT" 2>&1)"')).toBe(false);
  await check('[[ "$err" == *"is a link"* ]]', "error: $err");
});

it("trust-pinned trusts the file only while its sha256 and its main checkout are the ones given", async (ctx) => {
  const { direct, check, predicate } = await fixture(ctx);
  await direct("declare REPO WT err hash other; commit_policy");
  await direct('hash="$(field "$REPO" .sha256)"');
  expect(await predicate(`err="$(policy trust-pinned "$(printf '0%.0s' {1..64})" "$REPO" "$REPO" 2>&1)"`)).toBe(false);
  await check(
    '[[ "$err" == *"is sha256 ${hash:0:12} now, not the 000000000000 its card showed; nothing trusted"* ]]',
    "error: $err",
  );
  // The same bytes in another repo: the hash alone would trust them there.
  await direct(`other="$BATS_TEST_TMPDIR/other"
    git init -q "$other" && mkdir "$other/.bercail" && cp "$REPO/.bercail/policy.toml" "$other/.bercail/"
    other="$(cd "$other" && pwd -P)"`);
  expect(await predicate('err="$(policy trust-pinned "$hash" "$REPO" "$other" 2>&1)"')).toBe(false);
  await check(
    '[[ "$err" == *"$other is a checkout of $other now, not the $REPO its card showed; nothing trusted"* ]]',
    "error: $err",
  );
  await check('[[ ! -e "$TRUST" ]]', 'trusted on a stale card: $(cat "$TRUST")');
  for (const bad of ["short $REPO $REPO", "$hash relative $REPO", "$hash $REPO"]) {
    await direct(`bad="${bad}"`);
    expect(await predicate('err="$(policy trust-pinned $bad 2>&1)"')).toBe(false);
    await check('[[ "$err" == *"usage: bercail policy trust-pinned SHA256 MAIN_CHECKOUT REPO"* ]]', "error: $err");
  }
  await check('[[ "$(policy trust-pinned "$hash" "$REPO" "$WT")" == "trusted $WT/.bercail/policy.toml"* ]]');
  await check('[[ "$(field "$REPO" .trusted)" == true ]]');
});

it("trust-pinned from a worktree records the hash it checked, even if the file changes before the write, without jq", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  const [main, trust, hash] = (
    await direct(String.raw`declare REPO WT; commit_policy
    cd "$WT"
    mkdir -p "$(dirname "$TRUST")"
    mkfifo "$TRUST"
    printf -v _sc_out '%s\n%s\n%s' "$REPO" "$TRUST" "$(sha256sum <.bercail/policy.toml | cut -d' ' -f1)"`)
  ).split("\n");
  const file = `${main}.feature/.bercail/policy.toml`;
  writeFileSync(join(guards, "jq"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
  // The registry is read once the hash is checked. A pipe holds that read until the file is looser.
  const edit = spawn("sh", [
    "-c",
    'exec 3>"$1"; echo "agent_may_release = true" >>"$2"; printf %s "$3" >&3',
    "sh",
    trust!,
    file,
    JSON.stringify({ [main!]: { sha256: "old", extra: 1 } }).replace(/}$/, ',"receipt":1.0}'),
  ]);
  const result = await run(`policy trust-pinned ${hash} "$REPO" "$WT"`).finally(() => edit.kill());
  expect(result).toEqual({
    status: 0,
    output: [
      `trusted ${file} for ${main} (sha256 ${hash!.slice(0, 12)})`,
      "agents now: push ask, integrate direct, releases are the person's",
      "An edit to the file goes back to asking until you trust it again.",
    ].join("\n"),
  });
  expect(readFileSync(file, "utf8")).toContain("agent_may_release = true");
  const text = readFileSync(trust!, "utf8");
  expect(JSON.parse(text)).toEqual({
    [main!]: { file, sha256: hash, trusted_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) },
    receipt: 1,
  });
  expect(text).toContain('"receipt": 1.0');
  expect(statSync(trust!).mode & 0o777).toBe(0o600);
});

it("trust refuses a checkout whose name, or main checkout's name, loses a line break", async (ctx) => {
  const { direct, run } = await fixture(ctx);
  const trust = await direct(String.raw`cd "$BATS_TEST_TMPDIR"
    for repo in twin $'twin\n' $'twin\nother' $'gone\nother' $'real\n'; do
      git init -q "$repo"
      git -C "$repo" commit -q --allow-empty -m init
      write_policy "$repo"
    done
    git -C $'twin\nother' worktree add -q -b feature "$PWD/linked"
    write_policy linked
    ln -s $'real\n' link
    mkdir -p "$(dirname "$TRUST")"
    jq -n --arg m "$(pwd -P)/twin" '{($m):{sha256:"kept"}}' >"$TRUST"
    _sc_out="$TRUST"`);
  const before = readFileSync(trust);
  for (const dir of ["$'twin\\n'", "$'twin\\nother'", "$'gone\\nother'", "linked", "link"]) {
    expect(await run(`policy trust ${dir}`), dir).toEqual({
      status: 1,
      output: "bercail policy: ambiguous checkout path; use a name without line breaks",
    });
    expect(readFileSync(trust)).toEqual(before);
  }
});

it("trust refuses a worktree when Git's listing gives untrust another key", async (ctx) => {
  const { direct, run, guards } = await fixture(ctx);
  const [git, wt, trust] = (
    await direct(String.raw`declare REPO WT; commit_policy
    printf -v _sc_out '%s\n%s\n%s' "$(command -v git)" "$WT" "$TRUST"`)
  ).split("\n");
  writeFileSync(
    join(guards, "git"),
    `#!/bin/sh\ncase "$*" in *"worktree list --porcelain") exit 1 ;; esac\nexec '${git}' "$@"\n`,
    { mode: 0o755 },
  );
  expect(await run('policy trust "$WT"')).toEqual({
    status: 1,
    output: `bercail policy: cannot determine the main checkout for ${wt}`,
  });
  expect(existsSync(trust!)).toBe(false);
});

it("a trust registry that is not one UTF-8 JSON object refuses a trust and keeps its bytes", async (ctx) => {
  const { direct, run } = await fixture(ctx);
  const [trust, hash] = (
    await direct(String.raw`declare REPO WT; commit_policy
    mkdir -p "$(dirname "$TRUST")"
    printf -v _sc_out '%s\n%s' "$TRUST" "$(field "$REPO" .sha256)"`)
  ).split("\n");
  for (const bytes of ["{} {}", '{"a": ', "[]", "7", '{"\xff":{}}']) {
    writeFileSync(trust!, bytes, "latin1");
    for (const verb of ["trust", `trust-pinned ${hash} "$REPO"`]) {
      const result = await run(`policy ${verb} "$REPO"`);
      expect(result, `${verb} on ${bytes}`).toEqual({
        status: 1,
        output: `bercail policy: cannot read ${trust} as one UTF-8 JSON object; nothing changed`,
      });
      expect(readFileSync(trust!, "latin1")).toBe(bytes);
      expect(readdirSync(dirname(trust!))).toEqual(["policy-trust.json"]);
    }
  }
});

it.skipIf(process.getuid?.() === 0)(
  "trust grants nothing when it cannot read the policy or the registry, or replace the registry",
  async (ctx) => {
    const { direct, run } = await fixture(ctx);
    const [trust, policy] = (
      await direct(String.raw`declare REPO WT; commit_policy
      mkdir -p "$(dirname "$TRUST")"
      echo '{"/other":{"sha256":"kept"}}' >"$TRUST"
      printf -v _sc_out '%s\n%s' "$TRUST" "$REPO/.bercail/policy.toml"`)
    ).split("\n");
    const before = readFileSync(trust!);
    for (const [path, mode, usual, said] of [
      [policy!, 0o000, 0o644, `cannot read ${policy}: Permission denied; nothing trusted`],
      [trust!, 0o000, 0o600, `cannot read ${trust}: `],
      [dirname(trust!), 0o500, 0o700, `cannot replace ${trust}: `],
    ] as const) {
      chmodSync(path, mode);
      const result = await run('policy trust "$REPO"');
      chmodSync(path, usual);
      expect(result.status, path).toBe(1);
      expect(result.output).toContain(said);
      expect(result.output).not.toContain("agents now");
      expect(readFileSync(trust!)).toEqual(before);
    }
  },
);

it('config.toml [policy."<main checkout>"] overrides without trust', async (ctx) => {
  const { direct, check, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare REPO WT; commit_policy");
  await direct(`cat >"$CONFIG" <<EOF
[git]
"~/elsewhere" = "gh"

[policy."\${REPO/#$HOME/\\~}"]
push = "branch"
integrate = "pr"

[policy."/somewhere/else"]
push = "main"
EOF
    out="$(policy show --json "$WT")"`);
  await check(
    `jq -e '.policy.push == "branch" and .sources.push == "local" and .policy.integrate == "pr"' <<<"$out" >/dev/null`,
    "the local override: $out",
  );
});

it("bad values warn and fall back", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT err; commit_policy");
  await direct(String.raw`printf 'push = "always"\nmerge = "yes"\nintegrate = maybe\n' >"$WT/.bercail/policy.toml"
    err="$(policy show --json "$WT" 2>&1 >/dev/null)"`);
  await check(
    `[[ "$err" == *'push = "always" is not allowed'* && "$err" == *"unknown key merge"* && "$err" == *"integrate = maybe"* ]]`,
    "warnings: $err",
  );
  await direct('git -C "$WT" checkout -q -- .bercail/policy.toml');
});

it("an old commit key is ignored with a warning, and a temp repo with no remote is no special case", async (ctx) => {
  const { direct, check, predicate } = await fixture(ctx);
  await direct("declare SCRATCH err; scratch_repo");
  await direct(String.raw`mkdir -p "$SCRATCH/.bercail" && printf 'commit = "allow"\npush = "ask"\n' >"$SCRATCH/.bercail/policy.toml"
    err="$(policy show --json "$SCRATCH" 2>&1 >/dev/null)"`);
  await check('[[ "$err" == *"unknown key commit, ignored"* ]]', "an old commit key did not warn: $err");
  await check(
    `[[ "$(field "$SCRATCH" '[has("scratch"), (.policy | has("commit")), .policy.push] | join(" ")' 2>/dev/null)" == "false false ask" ]]`,
    'scratch or commit is still in the policy: $(policy show --json "$SCRATCH" 2>/dev/null)',
  );
  expect(await predicate('policy show "$SCRATCH" 2>/dev/null | grep "^scratch:" >/dev/null')).toBe(false);
});

it("errors say what is wrong", async (ctx) => {
  const { direct, check, predicate } = await fixture(ctx);
  await direct("declare SCRATCH err; scratch_repo");
  expect(await predicate('err="$(policy show "$BATS_TEST_TMPDIR" 2>&1)"')).toBe(false);
  await check('[[ "$err" == *"is not a git checkout"* ]]', "non-checkout error: $err");
  expect(await predicate('err="$(policy trust "$SCRATCH" 2>&1)"')).toBe(false);
  await check('[[ "$err" == *"does not exist; nothing to trust"* ]]', "trust error: $err");
});

it("the guard decides from bercail policy show --json", async (ctx) => {
  const { direct, check, run } = await fixture(ctx);
  await direct('declare REPO WT SCRATCH node; node="$NODE"');
  await direct(`commit_policy
    scratch_repo
    printf '[git]\\n"%s" = "gh"\\n' "$SCRATCH" >"$CONFIG"
    decide() {
    policy show --json "$1" | "$node" --no-warnings --input-type=module -e '
      import { readFileSync } from "node:fs";
      const { decideBash, policyFromJson } = await import(process.argv[1]);
      const json = JSON.parse(readFileSync(0, "utf8"));
      const headless = process.argv[3] === "headless" || process.argv[3] === "shep-bg";
      const input = { role: headless && process.argv[3] !== "shep-bg" ? "" : process.argv[3], hasUI: !headless, cwd: json.root,
        policies: { [json.root]: policyFromJson(json) }, branches: { [json.root]: "feature" } };
      const got = decideBash(process.argv[2], input);
      console.log(got.action + (got.warnings ? "+warning" : ""));
    ' "$ROOT/bstack/pi/extensions/guard.ts" "$2" "\${3:-}"
  }`);
  // A commit warns in a repo that asks, desk or headless; the judge and background
  // Shep are refused; a push there still asks, and is refused headless.
  await check('[[ "$(decide "$WT" "git commit -m x")" == allow+warning ]]');
  await check('[[ "$(decide "$WT" "git commit -m x" headless)" == allow+warning ]]');
  await check('[[ "$(decide "$WT" "git commit -m x" judge)" == block ]]');
  await check('[[ "$(decide "$WT" "git commit -m x" shep-bg)" == block ]]');
  await check('[[ "$(decide "$WT" "git push origin main")" == ask ]]');
  await check('[[ "$(decide "$WT" "git push origin main" headless)" == block ]]');
  await direct(String.raw`mkdir "$REPO/.entire"
    printf '{"enabled":true}\n' >"$REPO/.entire/settings.local.json"`);
  expect(await run('field "$WT" .entire && decide "$WT" "git push --all origin"')).toEqual({
    status: 0,
    output: "true\nblock",
  });
  await direct(String.raw`printf '{"enabled":true}\n' >"$REPO/.entire/settings.json"
    printf '{"enabled":false}\n' >"$REPO/.entire/settings.local.json"
    git -C "$REPO" add -f .entire/settings.local.json`);
  expect(await run('decide "$WT" "git push --all origin"')).toEqual({ status: 0, output: "block" });
  await direct('git -C "$REPO" rm -q --cached .entire/settings.local.json');
  await direct('policy trust "$WT" >/dev/null');
  await check('[[ "$(decide "$WT" "git commit -m x")" == allow+warning ]]');
  await check('[[ "$(decide "$WT" "git push origin main")" == allow ]]');
  await check('[[ "$(decide "$WT" "git push origin main" headless)" == allow ]]');
  await check('[[ "$(decide "$WT" "git push --force origin feature")" == block ]]');
  await check('[[ "$(decide "$WT" "git tag v1.0.0")" == ask ]]');
  await check('[[ "$(field "$WT" .entire)" == false ]]');
  await check('[[ "$(decide "$WT" "git push --all origin")" == allow ]]');
  await direct(String.raw`mkdir -p "$WT/.entire" && printf '{"enabled": true}\n' >"$WT/.entire/settings.json"`);
  await check('[[ "$(field "$WT" .entire)" == true ]]');
  await check('[[ "$(decide "$WT" "git push --all origin")" == block ]]');
  await check('[[ "$(decide "$REPO" "git push --all origin")" == block ]]');
  await direct(String.raw`rm -rf "$WT/.entire"
    printf 'rules = "changed"\n' >>"$WT/.bercail/policy.toml"`);
  await check('[[ "$(decide "$WT" "git push origin main")" == ask ]]');
  await direct(String.raw`other="$BATS_TEST_TMPDIR/other"$'\n'"desk"
    git -C "$REPO" worktree add -q --detach "$other"
    mkdir "$other/.entire"
    printf '{}\n' >"$other/.entire/settings.json"`);
  await check('[[ "$(decide "$WT" "git push --all origin")" == block ]]');
  await direct(`git -C "$WT" checkout -q -- .bercail/policy.toml
    : >"$CONFIG"`);
  await check('[[ "$(decide "$SCRATCH" "git commit -m x" headless)" == allow+warning ]]');
  await check('[[ "$(decide "$SCRATCH" "git push /tmp/x.git HEAD:main")" == ask ]]');
});

it("review keys: by stakes, no high-stakes path, and budgets of 400 and 1000 lines by default", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await check(
    `[[ "$(field "$REPO" '.policy | [.review, (.high_stakes | length), .diff_budget, .review_budget] | join(" ")')" == "by-stakes 0 400 1000" ]]`,
    'defaults: $(policy show --json "$REPO" | jq -c .policy)',
  );
});

it("review keys: review none and a bigger budget wait for trust; high_stakes and a smaller budget apply at once", async (ctx) => {
  const { direct, check, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare REPO WT; init_repo");
  await direct(String.raw`review_policy 'review = "none"\ndiff_budget = 800\nreview_budget = 500\nhigh_stakes = ["lib/policy.sh"]\n'
    out="$(policy show --json "$REPO")"`);
  await check(
    `jq -e '.policy.review == "by-stakes" and .policy.diff_budget == 400 and .policy.review_budget == 500
    and .policy.high_stakes == ["lib/policy.sh"] and .untrusted == ["review", "diff_budget"]' <<<"$out" >/dev/null`,
    "untrusted: $out",
  );
  await direct('policy trust "$REPO" >/dev/null');
  await check(
    `[[ "$(field "$REPO" '.policy | [.review, .diff_budget] | join(" ")')" == "none 800" ]]`,
    'trusted: $(policy show --json "$REPO" | jq -c .policy)',
  );
});

it("review keys: high_stakes takes one glob a line, without blanks or comments, or a one-line array, and show lists them", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT; init_repo");
  await direct(String.raw`review_policy 'high_stakes = """\nlib/policy.sh\n# the installer\n  install.sh  \n\n"""\n'`);
  await check(
    `[[ "$(field "$REPO" '.policy.high_stakes | join(",")')" == "lib/policy.sh,install.sh" ]]`,
    'lines: $(policy show --json "$REPO" | jq -c .policy.high_stakes)',
  );
  await check(
    `policy show "$REPO" | grep -x '  install.sh' >/dev/null`,
    'show lists the globs: $(policy show "$REPO")',
  );
  await direct(String.raw`review_policy 'high_stakes = ["workers/", "site/worker*"]\n'`);
  await check(
    `[[ "$(field "$REPO" '.policy.high_stakes | join(",")')" == "workers/,site/worker*" ]]`,
    'array: $(policy show --json "$REPO" | jq -c .policy.high_stakes)',
  );
});

it("review keys: bad values warn and fall back", async (ctx) => {
  const { direct, check } = await fixture(ctx);
  await direct("declare REPO WT err; init_repo");
  await direct(String.raw`mkdir -p "$REPO/.bercail"
    printf 'review = "sometimes"\nhigh_stakes = ["../outside", ":(top)x"]\ndiff_budget = 0\nreview_budget = "lots"\n' >"$REPO/.bercail/policy.toml"
    err="$(policy show --json "$REPO" 2>&1 >/dev/null)"`);
  await check(
    `[[ "$err" == *'review = "sometimes" is not allowed'* && "$err" == *'high_stakes = ["../outside",":(top)x"] is not allowed'* && "$err" == *'diff_budget = 0 is not allowed'* && "$err" == *'review_budget = "lots" is not allowed'* ]]`,
    "warnings: $err",
  );
  await check(
    `[[ "$(field "$REPO" '[.sources.review, .sources.high_stakes, .sources.diff_budget] | join(" ")' 2>/dev/null)" == "default default default" ]]`,
    'bad values were used: $(policy show --json "$REPO" 2>/dev/null | jq -c .sources)',
  );
});

it("required_ci: a list of workflow files, empty by default, that counts only once trusted", async (ctx) => {
  const { direct, check, localOut } = await fixture(ctx);
  await localOut("child");
  await direct("declare REPO WT err; init_repo");
  await check(
    `[[ "$(field "$REPO" '.policy.required_ci | tojson')" == '[]' ]]`,
    'default: $(policy show --json "$REPO" | jq -c .policy)',
  );
  await direct(String.raw`review_policy 'required_ci = [".github/workflows/ci.yml", ".github/workflows/lint.yaml"]\n'
    out="$(policy show --json "$REPO")"`);
  await check(
    `jq -e '.policy.required_ci == [] and .untrusted == ["required_ci"]' <<<"$out" >/dev/null`,
    "untrusted counted: $out",
  );
  await direct('policy trust "$REPO" >/dev/null');
  await check(
    `[[ "$(field "$REPO" '[.policy.required_ci[], .sources.required_ci] | join(" ")')" == ".github/workflows/ci.yml .github/workflows/lint.yaml repo" ]]`,
    'trusted: $(policy show --json "$REPO" | jq -c .policy)',
  );
  for (const bad of [
    '"ci.yml"',
    '[".github/workflows/ci.yml", ".github/workflows/ci.yml"]',
    '["ci.yml"]',
    '[".github/workflows/../x.yml"]',
    '[".github/workflows/ci.txt"]',
    "[7]",
  ]) {
    await direct("bad=$1", bad);
    await direct(String.raw`review_policy "required_ci = $bad\n"
      policy trust "$REPO" >/dev/null
      err="$(policy show --json "$REPO" 2>&1 >/dev/null)"`);
    await check(`[[ "$err" == *'required_ci = '*' is not allowed'* ]]`, "$bad passed: $err");
    await check(
      `[[ "$(field "$REPO" '[(.policy.required_ci | tojson), .sources.required_ci] | join(" ")' 2>/dev/null)" == "[] default" ]]`,
      '$bad was used: $(policy show --json "$REPO" 2>/dev/null | jq -c .policy.required_ci)',
    );
  }
});
